module.exports = async function(client, con, interaction, data) {

  con.query(`SELECT * FROM staff WHERE userid=${interaction.user.id}`, async (err, row) => {
    if(err) throw err;
    if(!row[0]) return interaction.reply({content: `You are not a staff member!`, ephemeral: true}).catch(e => {});
    if(interaction.message.content.includes(interaction.user.username)) return interaction.reply({content: `You are already reviewing this submission!`, ephemeral: true}).catch(e => {});
    let current = interaction.message.content || `**Currently Reviewing:**`
    current = current + `\n- ${interaction.user.username}`;
    await interaction.update({ content: current }).catch(e => {});
  });
};