const { serviceLog } = require('../discord-access');
module.exports = async (client, db, guild) => {
    if (!guild.available) return;
    await db.transaction(async tx => {
        await tx.run('DELETE FROM ban_enforcement WHERE guildid = ?', [guild.id]);
        await tx.run('DELETE FROM guilds WHERE guildid = ?', [guild.id]);
    });
    await serviceLog(client, client.config.guildLogs, { content: `Bot left guild ${guild.id}.` });
};
