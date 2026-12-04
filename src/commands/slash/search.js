const { ApplicationCommandOptionType } = require('discord.js');
const { isBanned } = require('../../moderation');
const { privateReply } = require('../../components/submissions');

exports.run = async (client, db, interaction) => {
    const active = await isBanned(db, interaction.options.getString('userid', true));
    await interaction.reply(privateReply(active ? 'This user has an active global ban.' : 'This user has no active global ban.'));
};
exports.info = { name: 'search', description: 'Check whether a user has an active ban.',
    options: [{ name: 'userid', description: 'Discord user ID', type: ApplicationCommandOptionType.String, required: true }] };
