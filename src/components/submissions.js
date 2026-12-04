const { ActionRowBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');
const { randomToken, RequestError, recordId } = require('../security');
const { submission, insertSubmission, reviewRecord, isStaff, isBanned, activeBan, decide } = require('../moderation');
const { baseEmbed, button, postReview, postDecision } = require('../notifications');
const { rateLimit } = require('../db');

const privateReply = content => ({ content, flags: MessageFlags.Ephemeral });
const submitKind = kind => ['report', 'appeal'].includes(kind);

function input(customId, label, max, value, style = TextInputStyle.Paragraph) {
    const field = new TextInputBuilder().setCustomId(customId).setLabel(label).setStyle(style).setRequired(true).setMaxLength(max);
    if (value) field.setValue(value.slice(0, max));
    return new ActionRowBuilder().addComponents(field);
}

async function showSubmission(db, interaction, kind) {
    if (kind === 'appeal' && !await isBanned(db, interaction.user.id)) {
        throw new RequestError(403, 'You must have an active ban to appeal.');
    }
    const modal = new ModalBuilder().setCustomId(`submit:${kind}`).setTitle(kind === 'report' ? 'Report a user' : 'Appeal a ban');
    if (kind === 'report') modal.addComponents(input('userid', 'Discord user ID', 20, null, TextInputStyle.Short));
    modal.addComponents(input('reason', 'Reason', 1000));
    if (kind === 'report') modal.addComponents(input('proof', 'Evidence links', 1000));
    await interaction.showModal(modal);
}

async function createDraft(client, db, interaction, kind) {
    const actor = interaction.user.id;
    const entry = submission(kind, actor, {
        reason: interaction.fields.getTextInputValue('reason'),
        ...(kind === 'report' && { userId: interaction.fields.getTextInputValue('userid'), proof: interaction.fields.getTextInputValue('proof') }),
    });
    if (kind === 'appeal') {
        const ban = await activeBan(db, actor);
        if (!ban) throw new RequestError(403, 'You must have an active ban to appeal.');
        entry.banId = ban.banid;
    }
    const token = randomToken();
    await db.run('INSERT INTO discord_drafts (token, actor, kind, data, expires_at) VALUES (?, ?, ?, ?, ?)',
        [token, actor, kind, JSON.stringify(entry), Date.now() + 10 * 60000]);
    const embed = baseEmbed(client, kind === 'report' ? 'Confirm your report' : 'Confirm your appeal').setDescription(entry.reason);
    if (kind === 'report') embed.addFields({ name: 'Discord user ID', value: entry.userId }, { name: 'Evidence', value: entry.proof });
    await interaction.reply({ flags: MessageFlags.Ephemeral, embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
            button(`draft:confirm:${token}`, 'Submit', ButtonStyle.Success),
            button(`draft:cancel:${token}`, 'Cancel', ButtonStyle.Secondary))] });
}

async function finishDraft(client, db, interaction, action, token) {
    const actor = interaction.user.id;
    await interaction.deferUpdate();
    const queued = await db.one('SELECT kind FROM discord_drafts WHERE token = ? AND actor = ? AND expires_at > ?',
        [token, actor, Date.now()]);
    if (queued && action === 'confirm') await rateLimit(db, 'submission:' + queued.kind, actor, client.config.limits[queued.kind]);
    const applied = await db.transaction(async tx => {
        const draft = await tx.one('SELECT kind, data FROM discord_drafts WHERE token = ? AND actor = ? AND expires_at > ? FOR UPDATE',
            [token, actor, Date.now()]);
        if (!draft) throw new RequestError(409, 'This confirmation expired or has already been used.');
        await tx.run('DELETE FROM discord_drafts WHERE token = ? AND actor = ?', [token, actor]);
        if (action === 'cancel') return null;
        return { kind: draft.kind, row: await insertSubmission(tx, draft.kind, actor, draft.data) };
    });
    if (applied) await postReview(client, applied.kind, applied.row);
    await interaction.editReply({ content: applied ? `Submission #${applied.row.recordId} received.` : 'Submission cancelled.',
        embeds: [], components: [] });
}

async function review(client, db, interaction, [action, kind, rawId]) {
    if (!submitKind(kind)) return;
    const rid = recordId(rawId);
    const actor = interaction.user.id;
    if (!await isStaff(db, actor)) throw new RequestError(403, 'This operation requires database staff access.');
    const row = await reviewRecord(db, kind, rid);
    if (!row || row.status !== 0) throw new RequestError(409, 'This submission is no longer pending.');

    const accept = action === 'accept';
    if (interaction.isButton()) {
        const modal = new ModalBuilder().setCustomId(`review:${action}:${kind}:${rid}`)
            .setTitle(accept ? `Accept ${kind}` : `Deny ${kind}`);
        if (accept && kind === 'appeal') {
            modal.addComponents(input('banid', 'Confirm the ban ID', 10, row.ban_id === null ? null : String(row.ban_id), TextInputStyle.Short));
        } else {
            modal.addComponents(input('reason', accept ? 'Ban reason' : 'Decision reason', 1000, accept ? row.reason : null));
            if (accept) modal.addComponents(input('proof', 'Evidence URL', 1000, row.proof?.split(/\s+/)[0]));
        }
        return interaction.showModal(modal);
    }

    const details = accept && kind === 'appeal'
        ? { expectedBanId: recordId(interaction.fields.getTextInputValue('banid')) }
        : { reason: interaction.fields.getTextInputValue('reason'),
            ...(accept && { proof: interaction.fields.getTextInputValue('proof') }) };
    if (kind === 'appeal' && accept && row.ban_id !== null && row.ban_id !== details.expectedBanId) {
        throw new RequestError(409, 'The supplied ban ID differs from the ban being appealed.');
    }
    await interaction.deferUpdate();
    const result = await decide(db, kind, rid, actor, accept, details);
    await postDecision(client, db, kind, result, accept);
    await interaction.editReply({ content: `Submission ${accept ? 'accepted' : 'denied'}.`, components: [] });
}

module.exports = { privateReply, input, showSubmission, createDraft, finishDraft, review };
