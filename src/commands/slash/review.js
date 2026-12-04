const { ApplicationCommandOptionType, MessageFlags } = require('discord.js');
const { RequestError, recordId } = require('../../security');
const { isStaff, reviewRecord } = require('../../moderation');
const { reviewMessage } = require('../../notifications');

exports.run = async (client, db, interaction) => {
    if (!await isStaff(db, interaction.user.id)) throw new RequestError(403, 'This operation requires database staff access.');
    const kind = interaction.options.getString('kind', true);
    if (!['report', 'appeal'].includes(kind)) throw new RequestError(400, 'Choose a submission type.');
    const row = await reviewRecord(db, kind, recordId(interaction.options.getString('id', true)));
    if (!row || row.status !== 0) throw new RequestError(409, 'This submission is no longer pending.');
    await interaction.reply({ ...reviewMessage(client, kind, row), flags: MessageFlags.Ephemeral });
};
exports.info = { name: 'review', description: 'Open a pending submission using its record ID.', options: [
    { name: 'kind', description: 'Submission type', type: ApplicationCommandOptionType.String, required: true,
        choices: [{ name: 'Report', value: 'report' }, { name: 'Appeal', value: 'appeal' }] },
    { name: 'id', description: 'Submission record ID', type: ApplicationCommandOptionType.String, required: true },
] };
