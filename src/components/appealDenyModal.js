const { promisify } = require('node:util');

module.exports = async function(client, con, interaction) {
    const appealId = /^Appeal ID: (\d+)$/.exec(interaction.message?.embeds[0]?.footer?.text)?.[1];
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!appealId || !reason) {
        return interaction.reply({ content: 'Open the denial form from the appeal and enter a reason.', ephemeral: true });
    }

    await interaction.deferUpdate();
    const query = promisify(con.query).bind(con);
    const logError = error => { if (client.config.debugmode) console.error(error); };
    const notifyStaff = content => interaction.followUp({ content, ephemeral: true }).catch(logError);

    let appeal;
    try {
        [appeal] = await query('SELECT userid FROM appeals WHERE appealid = ? AND status = 0', [appealId]);
        if (!appeal) return notifyStaff(`Appeal #${appealId} is missing or already resolved.`);

        const denial = ` | Denied by ${interaction.user.username} - Reason:\n${reason}`;
        const result = await query(
            "UPDATE appeals SET status = 2, reason = CONCAT(COALESCE(reason, ''), ?) WHERE appealid = ? AND status = 0",
            [denial, appealId]
        );
        if (!result.affectedRows) return notifyStaff(`Appeal #${appealId} is already resolved.`);
    } catch (error) {
        logError(error);
        return notifyStaff(`Could not save the denial for appeal #${appealId}.`);
    }

    const { MessageActionRow, MessageButton, MessageEmbed } = client.discord;
    const buttons = new MessageActionRow().addComponents(
        new MessageButton().setCustomId('reportDisabled').setLabel('Status:').setStyle('SECONDARY').setDisabled(true),
        new MessageButton().setCustomId('reportDisabled2').setLabel('Denied').setStyle('DANGER').setDisabled(true),
        new MessageButton().setCustomId('reportDisabled3').setLabel('Denied by:').setStyle('SECONDARY').setDisabled(true),
        new MessageButton().setCustomId('reportDisabled4').setLabel(interaction.user.username).setStyle('SECONDARY').setDisabled(true)
    );
    const logContent = `**Denial Reason:**\n${reason}`;
    await interaction.editReply({
        content: logContent.length > 2000 ? logContent.slice(0, 1999) + '…' : logContent,
        components: [buttons],
        allowedMentions: { parse: [] }
    }).catch(logError);

    try {
        const appellant = await client.users.fetch(appeal.userid);
        const description = `${interaction.user.tag} has denied your appeal.\n\n**Reason:**\n${reason}`;
        const embed = new MessageEmbed()
            .setColor(client.config.themeColor)
            .setTitle('Appeal Denied!')
            .setDescription(description.length > 4096 ? description.slice(0, 4095) + '…' : description)
            .setThumbnail(client.user.avatarURL({ dynamic: true }))
            .setTimestamp();
        await appellant.send({ embeds: [embed] });
    } catch (error) {
        logError(error);
        await notifyStaff(`Appeal #${appealId} was denied. Discord could not deliver the DM to the appellant.`);
    }
};
