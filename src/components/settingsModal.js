module.exports = async function(client, con, interaction, data) {
    let logging = await interaction.fields.getTextInputValue('logging');
    logging = logging.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");

    interaction.deferReply({ ephemeral: true }).catch(e => {});

    await con.query(`SELECT * FROM guilds WHERE guildid="${interaction.guild.id}"`, async (err, row) => {
        if(err) throw err;
        if(!row[0]) return;
        let targetChannel = await client.channels.fetch(row[0].logging).catch(e => {});
        if (targetChannel) {
            const webhooks = await targetChannel.fetchWebhooks();

            // Find the follower webhook linked to the specific source announcement channel
            const followerWebhook = await webhooks.find(
                (wh) => wh.type === 'Channel Follower' && wh.sourceChannel?.id === client.config.mainFeedLogs // sourceChannelId
            );

            if (followerWebhook) {
                await followerWebhook.delete('Changing Logging Channel');
            }
        }
    });

    await con.query(`UPDATE guilds SET logging="${logging}" WHERE guildid="${interaction.guild.id}"`, async (err, row) => {
        if(err) throw err;

        const sourceChannel = await client.channels.fetch(client.config.mainFeedLogs).catch(e => {});
        const targetChannelId = logging;

        if (sourceChannel && sourceChannel.type === 'GUILD_NEWS') {
            await sourceChannel.addFollower(targetChannelId, 'Changing Logging Channel');
        };

        await interaction.updateReply({ content: `Logging Channel Updated: <#${logging}>`, ephemeral: true }).catch(e => {});
    });
    
};