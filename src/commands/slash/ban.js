const { ApplicationCommandOptionType, MessageFlags } = require('discord.js');
const { RequestError } = require('../../security');
const { changeBan, isStaff } = require('../../moderation');
const { postBan } = require('../../notifications');

async function run(client, db, interaction) {
    if (!await isStaff(db, interaction.user.id)) throw new RequestError(403, 'This operation requires database staff access.');
    if (!interaction.options.getBoolean('confirm', true)) throw new RequestError(400, 'Confirm the global moderation action.');
    const userId = interaction.options.getString('userid', true);
    const add = interaction.commandName === 'ban';
    const details = add ? {
        reason: interaction.options.getString('reason', true), proof: interaction.options.getString('proof', true),
    } : {};
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ban = await changeBan(db, interaction.user.id, userId, add, details);
    await postBan(client, db, ban, add);
    await interaction.editReply(`Global ban #${ban.banid} ${add ? 'created' : 'removed'}.`);
}

const user = { name: 'userid', description: 'Discord user ID', type: ApplicationCommandOptionType.String, required: true };
const confirm = { name: 'confirm', description: 'Confirm this global action', type: ApplicationCommandOptionType.Boolean, required: true };

module.exports = {
    run, info: { name: 'ban', description: 'Ban a user in the global database.', options: [
        user, { name: 'reason', description: 'Reason for the ban', type: ApplicationCommandOptionType.String, required: true },
        { name: 'proof', description: 'Evidence URL', type: ApplicationCommandOptionType.String, required: true }, confirm,
    ] },
    unban: { run, info: { name: 'unban', description: 'Remove a global database ban.', options: [user, confirm] } },
};
