const { baseEmbed } = require('../notifications');
const pages = [
    '/ping · /help · /invite · /search · /report · /appeal · /credits',
    '/settings',
    '/ban · /unban · /review · /announce · /staffadd · /staffremove',
    'Created by Hyperz, LouDawg, Joe Mama, Jordan2139 and Sandwich.',
];
module.exports = async (client, db, interaction) => {
    const page = /^[0-3]$/.test(interaction.values[0]) && pages[Number(interaction.values[0])];
    if (page) await interaction.update({ embeds: [baseEmbed(client, 'Help').setDescription(page)] });
};
