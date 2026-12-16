const { randomBytes } = require('node:crypto');
const { ProgramError, requireValue } = require('./validation');
const { mentions, embed, modal, makeControls } = require('./panel-ui');
const handlers = {
    setup: require('./setup-panel'),
    admin: require('./admin-panel'),
    customer: require('./customer-panel')
};

const sessions = new WeakMap();
const lifetime = 12 * 60 * 1000;
const reopen = 'This panel has expired or changed. Open it again from the slash command or report.';

function context(client, interaction, session) {
    const program = client.program;
    return { client, interaction, ...program, ...makeControls(session), session,
        actor: interaction.user.id, guildId: interaction.guildId,
        view(title, description, components = [], fields = []) {
            const body = [session.feedback, description].filter(Boolean).join('\n\n');
            return { content: null, embeds: [embed(program.settings.themeColor, title, body, fields)],
                components: components.filter(Boolean), allowedMentions: mentions };
        } };
}

function errorReply(client, error) {
    if (!(error instanceof ProgramError)) console.error('[PTD Program] Could not update a program panel.');
    return { content: null, embeds: [embed(client.program?.settings.themeColor, 'Program panel',
        error instanceof ProgramError ? error.message : 'The program is temporarily unavailable. Open the panel again to retry.')], components: [], allowedMentions: mentions };
}

async function render(client, interaction, session, action = 'open', values = []) {
    const handler = handlers[session.kind];
    const ctx = context(client, interaction, session);
    await handler.authorize(ctx);
    if (action !== 'open') await handler.act(ctx, action, values);
    session.version++;
    session.controls.clear();
    const payload = await handler.render(ctx);
    await interaction.editReply(payload);
}

async function open(client, interaction, kind, data = {}) {
    await interaction.deferReply({ ephemeral: true });
    if (!client.program) return interaction.editReply({ content: 'The PTD organization program is currently disabled.' });
    let panels = sessions.get(client);
    if (!panels) sessions.set(client, panels = new Map());
    for (const [id, panel] of panels) {
        if (panel.expires <= Date.now()) panels.delete(id);
    }
    if (panels.size >= 1000) panels.delete(panels.keys().next().value);
    const session = { id: randomBytes(12).toString('base64url'), version: 0, expires: Date.now() + lifetime,
        actor: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId,
        kind, data, controls: new Map() };
    panels.set(session.id, session);
    try {
        await render(client, interaction, session);
    } catch (error) {
        panels.delete(session.id);
        await interaction.editReply(errorReply(client, error));
    }
}

async function component(client, interaction) {
    const [, id, version, action] = interaction.customId.split(':');
    if (id === 'report') return open(client, interaction, 'customer', { reportId: version });

    const panels = sessions.get(client);
    const session = panels?.get(id);
    const privateReply = content => interaction.reply({ content, ephemeral: true, allowedMentions: mentions });
    if (!client.program || !session || session.expires <= Date.now() || String(session.version) !== version ||
        session.actor !== interaction.user.id || session.guildId !== interaction.guildId || session.channelId !== interaction.channelId) {
        return privateReply(reopen);
    }
    if (session.busy) return privateReply('This panel is already processing a selection.');
    session.busy = true;
    const isSubmit = interaction.isModalSubmit();
    let deferred = false;
    try {
        const handler = handlers[session.kind];
        const ctx = context(client, interaction, session);
        if (isSubmit) {
            requireValue(session.modal === action && interaction.isFromMessage(), reopen);
        } else {
            requireValue(session.controls.has(action), reopen);
            const selection = session.controls.get(action);
            const values = interaction.values || [];
            requireValue(selection ? values.length >= selection.min && values.length <= selection.max &&
                new Set(values).size === values.length && values.every(value => selection.allowed.has(value)) : values.length === 0, reopen);
            const form = handler.forms?.[action];
            if (form) {
                await handler.authorize(ctx);
                const { title, fields } = form(ctx);
                const submitAction = 'submit-' + action;
                await interaction.showModal(modal(ctx.id(submitAction), title, fields));
                session.modal = submitAction;
                return;
            }
        }
        await interaction.deferUpdate();
        deferred = true;
        session.modal = undefined;
        session.feedback = null;
        await render(client, interaction, session, action, interaction.values || []);
    } catch (error) {
        const payload = errorReply(client, error);
        if (deferred && error instanceof ProgramError && error.status !== 401 && error.status !== 403 && error.status !== 404) {
            session.feedback = error.message;
            try {
                await render(client, interaction, session);
                return;
            } catch { /* Fall back to a reopen prompt when the view is no longer available. */ }
        }
        if (deferred) {
            panels.delete(id);
            await interaction.editReply(payload);
        } else {
            await interaction.reply({ embeds: payload.embeds, ephemeral: true, allowedMentions: mentions });
        }
    } finally {
        session.busy = false;
    }
}

module.exports = { component, open };
