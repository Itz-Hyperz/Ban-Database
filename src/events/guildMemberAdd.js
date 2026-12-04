const { activeBan, afterCommit } = require('../moderation');
const { guildSettings, enforce, sendGuildLog } = require('../discord-access');
const { guildBanMessage } = require('../notifications');

module.exports = async (client, db, member) => {
    const ban = await activeBan(db, member.id);
    if (!ban) return;
    const settings = await guildSettings(db, member.guild.id);
    const applied = settings.autobans && await afterCommit('join_enforcement_failed',
        () => enforce(client, db, member.guild, ban, 'ban'), { guildId: member.guild.id, recordId: ban.banid });
    await sendGuildLog(db, member.guild, settings, guildBanMessage(client, ban, true, applied));
};
