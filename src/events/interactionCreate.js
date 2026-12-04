const { MessageFlags } = require('discord.js');
const commands = require('../commands/registry');
const { RequestError, log } = require('../security');
const { rateLimit } = require('../db');
const { createDraft, finishDraft, review, privateReply } = require('../components/submissions');
const { settings } = require('../components/settings');
const { localModeration } = require('../components/local-moderation');
const help = require('../components/helpPageSelect');

async function dispatch(client, db, interaction) {
    if (interaction.isChatInputCommand()) {
        const command = commands.get(interaction.commandName);
        if (command) return command.run(client, db, interaction);
    }
    const customId = interaction.customId || '';
    if (interaction.isModalSubmit() && /^submit:(report|appeal)$/.test(customId)) {
        const kind = customId.split(':')[1];
        return createDraft(client, db, interaction, kind);
    }
    // Components and their modals must originate from a message sent by this bot.
    if (interaction.message?.author?.id !== client.user.id) return;
    if (interaction.isStringSelectMenu() && customId === 'helpPageSelect') return help(client, db, interaction);
    if (interaction.isButton() && /^draft:(confirm|cancel):[A-Za-z0-9_-]{43}$/.test(customId)) {
        return finishDraft(client, db, interaction, ...customId.split(':').slice(1));
    }
    if ((interaction.isButton() || interaction.isModalSubmit()) && /^review:(accept|deny):(report|appeal):[1-9]\d{0,9}$/.test(customId)) {
        const parts = customId.split(':').slice(1);
        const channelId = parts[1] === 'report' ? client.config.reportLogs : client.config.appealLogs;
        if (interaction.channelId === channelId || interaction.message.flags.has(MessageFlags.Ephemeral)) {
            return review(client, db, interaction, parts);
        }
    }
    if ((interaction.isButton() && /^settings:(bans|unbans|logging)$/.test(customId)) ||
        (interaction.isModalSubmit() && customId === 'settings:logging')) {
        return settings(client, db, interaction, customId.split(':')[1]);
    }
    if (interaction.isButton() && /^local:(ban|release|keep|unban):[1-9]\d{0,9}$/.test(customId)) {
        return localModeration(client, db, interaction, customId.split(':').slice(1));
    }
    if (interaction.isRepliable()) return interaction.reply(privateReply('This control has expired. Open a new command to continue.'));
}

async function handleInteraction(client, db, interaction) {
    if (!interaction.isRepliable()) return;
    try {
        if (!interaction.inGuild()) throw new RequestError(403, 'Commands are available in servers.');
        await rateLimit(db, 'discord', interaction.user.id, client.config.limits.discord);
        await dispatch(client, db, interaction);
    } catch (error) {
        if (!(error instanceof RequestError)) log('interaction_failed', error);
        const message = privateReply(error instanceof RequestError ? error.message : 'The request could not be completed.');
        try {
            if (interaction.deferred && interaction.isChatInputCommand()) await interaction.editReply({ content: message.content });
            else if (interaction.deferred || interaction.replied) await interaction.followUp(message);
            else await interaction.reply(message);
        } catch (replyError) {
            log('interaction_reply_failed', replyError);
        }
    }
}

module.exports = handleInteraction;
