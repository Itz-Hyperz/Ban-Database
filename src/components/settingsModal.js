module.exports = async function(client, con, interaction, data) {
    let logging = await interaction.fields.getTextInputValue('logging');
    logging = logging.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");

    await con.query(`UPDATE guilds SET logging="${logging}" WHERE guildid="${interaction.guild.id}"`, async (err, row) => {
        if(err) throw err;
        await interaction.reply({ content: `Logging Channel Updated: <#${logging}>`, ephemeral: true }).catch(e => {});
    });
    
};