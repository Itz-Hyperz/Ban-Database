const { ActionRowBuilder, ButtonStyle, ModalBuilder, TextInputStyle, MessageFlags } = require('discord.js');
const { button, baseEmbed } = require('../notifications');
const { requireGuildOwner, loggingChannel, validateLogging, guildSettings } = require('../discord-access');
const { input } = require('./submissions');

async function panel(client, db, guild) {
    const settings = await guildSettings(db, guild.id);
    const logging = await loggingChannel(guild, settings.logging);
    return {
        embeds: [baseEmbed(client, 'Guild settings').setDescription(
            `Auto-bans **${settings.autobans ? 'enabled' : 'disabled'}**\n` +
            `Auto-unbans **${settings.autounbans ? 'enabled' : 'disabled'}**\n` +
            `Logging channel **${logging?.name || 'None'}**`)],
        components: [new ActionRowBuilder().addComponents(
            button('settings:bans', 'Toggle auto-bans', settings.autobans ? ButtonStyle.Success : ButtonStyle.Secondary),
            button('settings:unbans', 'Toggle auto-unbans', settings.autounbans ? ButtonStyle.Success : ButtonStyle.Secondary),
            button('settings:logging', 'Change logging channel', ButtonStyle.Primary))],
    };
}

async function settings(client, db, interaction, action) {
    const guild = await requireGuildOwner(client, interaction.guildId, interaction.user.id, true);
    if (!action) return interaction.reply({ flags: MessageFlags.Ephemeral, ...await panel(client, db, guild) });
    if (action === 'logging' && interaction.isButton()) {
        return interaction.showModal(new ModalBuilder().setCustomId('settings:logging').setTitle('Change logging channel')
            .addComponents(input('channel', 'Channel ID or none', 20, null, TextInputStyle.Short)));
    }
    await interaction.deferUpdate();
    if (action === 'logging') {
        const channel = await validateLogging(guild, interaction.fields.getTextInputValue('channel'));
        await db.run('UPDATE guilds SET logging = ? WHERE guildid = ?', [channel, guild.id]);
    } else {
        const sql = action === 'bans' ? 'UPDATE guilds SET autobans = 1 - autobans WHERE guildid = ?'
            : 'UPDATE guilds SET autounbans = 1 - autounbans WHERE guildid = ?';
        await db.run(sql, [guild.id]);
    }
    await interaction.editReply(await panel(client, db, guild));
}

module.exports = { settings };
