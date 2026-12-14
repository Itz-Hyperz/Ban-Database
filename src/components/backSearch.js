module.exports = async function(client, con, interaction, data) {
    const footerText = interaction.message.embeds[0].footer.text;
    const pageMatch = footerText.match(/Page (\d+) of (\d+)/);
    let curr = Number(pageMatch[1]) - 1; // convert to 0-based

    // Get userid from the embed field
    const userField = interaction.message.embeds[0].fields.find(f => f.name === "__Banned User__");
    const userid = userField.value.match(/\*\*ID:\*\* (\d+)/)[1];

    await con.query(`SELECT * FROM bannedusers WHERE userid="${userid}" ORDER BY active DESC, banid DESC`, async (err, rows) => {
        if(err) throw err;
        if(!rows[0]) return;

        // Move to previous page (loop)
        let newIndex = curr - 1;
        if(newIndex < 0) newIndex = rows.length - 1;

        const ban = rows[newIndex];

        let banned;
        try {
            banned = await client.users.fetch(userid);
        } catch(e) {
            banned = { id: userid, tag: "Unknown User" };
        }

        let staff;
        try {
            staff = await client.users.fetch(ban.bannedby);
        } catch(e) {
            staff = { id: ban.bannedby, tag: "Unknown User" };
        }

        let embed = new client.discord.MessageEmbed()
            .setColor(client.config.themeColor)
            .setTitle("Ban Record")
            .setURL(ban.proof)
            .setThumbnail(client.user.avatarURL({ dynamic: true }))
            .setAuthor({ 
                name: ban.active ? "🟢 Active Ban" : "🔴 Inactive Ban", 
                iconURL: client.user.avatarURL({ dynamic: true }) 
            })
            .addFields(
                { name: "__Banned User__", value: `**ID:** ${banned.id}\n**Tag:** [||\`${banned.tag}\`||](https://discord.com/users/${banned.id})`, inline: true },
                { name: "__Staff Member__", value: `**ID:** ${staff.id}\n**Tag:** [${staff.tag}](https://discord.com/users/${staff.id})`, inline: true },
                { name: "Reason", value: `${ban.reason}`, inline: false },
            )
            .setFooter({ 
                text: `Ban ID: ${ban.banid}  •  Page ${newIndex + 1} of ${rows.length}`, 
                iconURL: client.user.avatarURL({ dynamic: true }) 
            });

        try {
            embed.setImage(ban.proof);
        } catch(e) {}

        const buttons = new client.discord.MessageActionRow()
            .addComponents(
                new client.discord.MessageButton()
                    .setStyle('SECONDARY')
                    .setLabel('Back')
                    .setCustomId('backSearch')
            )
            .addComponents(
                new client.discord.MessageButton()
                    .setStyle('SECONDARY')
                    .setLabel('Next')
                    .setCustomId('nextSearch')
            );

        interaction.update({ embeds: [embed], components: [buttons] }).catch(e => {
            if(client?.config?.debugmode) console.log(e);
        });
    });
};
