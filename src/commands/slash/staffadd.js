const { ApplicationCommandOptionType } = require('discord.js');
const { changeStaff } = require('../../moderation');
const { privateReply } = require('../../components/submissions');

async function run(client, db, interaction) {
    const target = interaction.options.getString('userid', true);
    const userId = /^<@!?(\d{17,20})>$/.exec(target)?.[1] || target;
    const add = interaction.commandName === 'staffadd';
    const changed = await changeStaff(db, client.config, interaction.user.id, userId, add);
    await interaction.reply(privateReply(changed ? `Staff access ${add ? 'granted' : 'revoked'}.`
        : `Staff access was already ${add ? 'granted' : 'absent'}.`));
}

const options = [{ name: 'userid', description: 'Discord user ID', type: ApplicationCommandOptionType.String, required: true }];
module.exports = {
    run, info: { name: 'staffadd', description: 'Grant database staff access.', options },
    remove: { run, info: { name: 'staffremove', description: 'Revoke database staff access.', options } },
};
