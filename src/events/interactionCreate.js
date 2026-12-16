const fs = require('node:fs');
module.exports = async function(client, con, interaction) {
    try {
        if (interaction.customId?.startsWith('ptd:')) return await require('../program/panels').component(client, interaction);
        if (['affiliate', 'partner', 'organization', 'customer'].includes(interaction.commandName)) {
            const command = ['affiliate', 'partner'].includes(interaction.commandName) ? require('../program/commands').legacyTierCommand :
                require('../commands/slash/' + interaction.commandName);
            if (interaction.isAutocomplete()) return await command.autocomplete(client, interaction);
            if (interaction.isCommand()) return await command.run(client, con, interaction);
        }
        if(!interaction.guild) return interaction.reply({ content: "Commands can not be run VIA DMs." }).catch(e => {});
        let c = interaction.customId || interaction.commandName;
        await con.query(`SELECT * FROM guilds WHERE guildid='${interaction?.guild?.id}'`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) await client.utils.guildAdd(client, con, interaction.guild.id);
            if (interaction.isCommand()) {
                if(!fs.existsSync(`./src/commands/slash/${c}.js`)) return interaction.reply({ content: "That is no longer a command! Please use `/help` to  view our new commands!", ephemeral: true }).catch(e => {});
                require(`../commands/slash/${c}.js`).run(client, con, interaction, row[0]);
            } else {
                require(`../components/${c}.js`)(client, con, interaction, row[0]);
            };
        });
    } catch(e) {
        if(!e.toString().toLowerCase().includes('unknown interaction')) {
            if(client.config.debugmode) console.log(e)
        };
    };
};
