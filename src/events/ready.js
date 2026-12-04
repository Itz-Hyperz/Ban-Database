const { ActivityType } = require('discord.js');
const commands = require('../commands/registry');
const { inviteURL, guildSettings } = require('../discord-access');
const { log } = require('../security');

module.exports = async (client, db) => {
    const updatePresence = async () => {
        try {
            const { count } = await db.one('SELECT COUNT(*) AS count FROM bannedusers WHERE active = 1');
            client.user.setPresence({ activities: [{ name: `${client.guilds.cache.size} guilds · ${count} active bans`,
                type: ActivityType.Competing }], status: 'dnd' });
        } catch (error) {
            log('presence_update_failed', error);
        }
    };
    const timer = setInterval(updatePresence, 60000);
    timer.unref();
    await updatePresence();
    for (const guild of client.guilds.cache.values()) await guildSettings(db, guild.id);
    await client.application.commands.set([...commands.values()].map(command => command.info));
    log('discord_ready', null, { invite: inviteURL(client.user.id) });
};
