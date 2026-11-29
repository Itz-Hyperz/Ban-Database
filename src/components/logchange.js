module.exports = async function(client, con, interaction, data) {
    
    
    const modal = new client.discord.Modal()
    .setCustomId('settingsModal')
    .setTitle('Update Logging Channel ID');

    const logging = new client.discord.TextInputComponent()
    .setCustomId('logging')
    .setLabel("Please input the channel ID you wish to use.")
    .setStyle('SHORT');

    const one = new client.discord.MessageActionRow().addComponents(logging);

    await modal.addComponents(one);
    await interaction.showModal(modal);
    
    
    // OLD BECAUSE WE DONT HAVE MESSAGE CONTENT INTENT ANYMORE
    // await interaction.reply({ content: "Please provide a channel to set the logging to.", ephemeral: true }).catch(function(e) { if(client?.config?.debugmode) console.log(e) });
    // const filter = (m) => m.author.id == interaction.user.id;
    // const collector = interaction.channel.createMessageCollector({ filter, time: 150000 });
    // let input;
    // collector.on('collect', async (m) => {
    //     if(m.content.toLowerCase() == 'cancel') {
    //         await m?.delete().catch(function(e) { if(client?.config?.debugmode) console.log(e) });
    //         collector.stop();
    //         return interaction.reply({ content: "Cancelled.", ephemeral: true }).catch(e => {
    //             interaction.editReply({ content: "Cancelled.", ephemeral: true }).catch(function(e) { if(client?.config?.debugmode) console.log(e) });
    //         });
    //     };
    //     console.log('CONTENT: ', m.content);
    //     if(m.content.toLowerCase() == 'false') {
    //         input = 'none';
    //     } else {
    //         if(m.mentions.channels.first()) {
    //             input = m.mentions.channels.first().id;
    //         } else {
    //             input = m.content;
    //         };
    //     };
    //     await con.query(`UPDATE guilds SET logging="${input}" WHERE guildid="${interaction.guild.id}"`, async (err, row) => {
    //         if(err) throw err;
    //         await m.delete().catch(function(e) { if(client?.config?.debugmode) console.log(e) });
    //         interaction.editReply({ content: `**Logging Channel Updated!**`, ephemeral: true })
    //         collector.stop();
    //         return;
    //     });
    // });
};