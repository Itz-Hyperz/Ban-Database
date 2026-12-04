const { guildSettings, serviceLog } = require('../discord-access');
module.exports = async (client, db, guild) => {
    await guildSettings(db, guild.id);
    await serviceLog(client, client.config.guildLogs, { content: `Bot joined guild ${guild.id}.` });
};
