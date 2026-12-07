// src/commands/slash/updatebans.js

exports.run = async function(client, con, interaction, data) {
    // 1. Owner check only
    const owner = await interaction.guild.fetchOwner().catch(() => null);
    if (!owner || interaction.user.id !== owner.user.id) {
        return interaction.reply({
            content: "Only the server owner can run this command.",
            ephemeral: true
        }).catch(() => {});
    }

    // 2. Defer because this can take time on large servers
    await interaction.deferReply({ ephemeral: true }).catch(() => {});

    try {
        // 3. Fetch all members in the server (most efficient way)
        const members = await interaction.guild.members.fetch();
        const memberIds = [...members.keys()]; // Array of snowflake strings

        if (memberIds.length === 0) {
            return interaction.editReply({ content: "No members found in this server." }).catch(() => {});
        }

        // 4. Chunked lookup – only get bans for people actually in this server
        // This is the key change that makes it scale to 50k+ bans
        const chunkSize = 500;
        const matchedBans = [];

        for (let i = 0; i < memberIds.length; i += chunkSize) {
            const chunk = memberIds.slice(i, i + chunkSize);
            const placeholders = chunk.map(() => '?').join(',');

            const rows = await new Promise((resolve, reject) => {
                con.query(
                    `SELECT userid, reason, proof, bannedby, banid 
                     FROM bannedusers 
                     WHERE active = true AND userid IN (${placeholders})`,
                    chunk,
                    (err, result) => {
                        if (err) reject(err);
                        else resolve(result || []);
                    }
                );
            });

            matchedBans.push(...rows);
        }

        // 5. Nothing to enforce
        if (matchedBans.length === 0) {
            const emptyEmbed = new client.discord.MessageEmbed()
                .setColor(client.config.themeColor || "#2f3136")
                .setTitle("Update Bans")
                .setDescription("The list is empty. No banned users from the database are currently in this server.")
                .setTimestamp()
                .setFooter({ text: `Requested by ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL({ dynamic: true }) });

            return interaction.editReply({ embeds: [emptyEmbed] }).catch(() => {});
        }

        // 6. Prepare the list of people to ban
        const toEnforce = matchedBans.map(banData => {
            const member = members.get(banData.userid);
            return { member, banData };
        }).filter(item => item.member && !item.member.user.bot);

        // 7. Enforce bans with rate-limit protection + DM attempt
        const concurrency = 3;
        const delayMs = 400;
        const results = [];

        const queue = [...toEnforce];

        const workers = Array(concurrency).fill().map(async () => {
            while (queue.length > 0) {
                const item = queue.shift();
                if (!item) break;

                const { member, banData } = item;
                const user = member.user;
                const reason = banData.reason || "No reason provided";
                let proof = banData.proof || "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
                const banId = banData.banid;

                // Fetch original staff member for the embed
                let staff;
                try {
                    staff = await client.users.fetch(banData.bannedby).catch(() => null);
                } catch {
                    staff = null;
                }
                if (!staff) {
                    staff = { id: banData.bannedby || "Unknown", tag: "Unknown Staff" };
                }

                // Same proof image logic as addBan()
                let useProof = false;
                if (typeof proof === "string" && proof.includes("http")) {
                    if (proof.includes("jpg") || proof.includes("png") || proof.includes("jpeg") || proof.includes("gif") || proof.includes("webp")) {
                        useProof = true;
                    }
                }

                // Build the exact same "You were banned!" embed from utils.js → addBan()
                const alertEmbed = new client.discord.MessageEmbed()
                    .setColor(client.config.themeColor)
                    .setTitle("You were banned!")
                    .setURL(proof)
                    .setThumbnail(client.user.avatarURL({ dynamic: true }))
                    .addFields(
                        { name: "__Banned User__", value: `**ID:** ${user.id}\n**Tag:** [||\`${user.tag}\`||](https://discord.com/users/${user.id})`, inline: true },
                        { name: "__Staff Member__", value: `**ID:** ${staff.id}\n**Tag:** [${staff.tag}](https://discord.com/users/${staff.id})`, inline: true },
                        { name: "Reason", value: `${reason}`, inline: false }
                    )
                    .setFooter({ text: `Ban ID: ${banId}`, iconURL: client.user.avatarURL({ dynamic: true }) });

                if (useProof) alertEmbed.setImage(proof);

                // Try to DM the user (ignore failures)
                try {
                    await user.send({ embeds: [alertEmbed] }).catch(() => {});
                } catch (e) {}

                // Actually ban them
                try {
                    await member.ban({
                        reason: `${reason} | ${proof} | ${client.user.tag}`,
                        days: 0
                    });

                    results.push({
                        success: true,
                        userTag: user.tag,
                        userId: user.id,
                        reason,
                        banId
                    });
                } catch (e) {
                    results.push({
                        success: false,
                        userTag: user.tag,
                        userId: user.id,
                        reason,
                        banId,
                        error: e.message || "Unknown error"
                    });

                    if (client.config.debugmode) {
                        console.log(`[updatebans] Failed to ban ${user.id} in ${interaction.guild.id}:`, e.message);
                    }
                }

                // Delay between bans
                await new Promise(r => setTimeout(r, delayMs));
            }
        });

        await Promise.all(workers);

        // 8. Build final response embed
        const success = results.filter(r => r.success);
        const failed  = results.filter(r => !r.success);

        let description = `Found **${toEnforce.length}** user(s) in this server that are banned in the database.\n\n`;

        if (success.length) {
            description += `**Successfully enforced (${success.length}):**\n`;
            const lines = success.slice(0, 35).map(r =>
                `• \`${r.userTag}\` (\`${r.userId}\`) – Ban ID: ${r.banId}`
            );
            description += lines.join("\n");
            if (success.length > 35) description += `\n…and ${success.length - 35} more.`;
            description += "\n\n";
        }

        if (failed.length) {
            description += `**Failed to ban (${failed.length}):**\n`;
            const failLines = failed.slice(0, 15).map(r =>
                `• \`${r.userTag}\` (\`${r.userId}\`) – ${r.error}`
            );
            description += failLines.join("\n");
            if (failed.length > 15) description += `\n…and ${failed.length - 15} more.`;
        }

        if (description.length > 4000) {
            description = description.slice(0, 3990) + "…";
        }

        const embed = new client.discord.MessageEmbed()
            .setColor(client.config.themeColor || "#2f3136")
            .setTitle("Update Bans – Complete")
            .setDescription(description)
            .setTimestamp()
            .setFooter({
                text: `Requested by ${interaction.user.tag} • ${success.length} banned / ${failed.length} failed`,
                iconURL: interaction.user.displayAvatarURL({ dynamic: true })
            });

        await interaction.editReply({ embeds: [embed] }).catch(() => {});

    } catch (err) {
        if (client.config.debugmode) console.log(err);
        await interaction.editReply({
            content: "An error occurred while running the update. Check the console for details."
        }).catch(() => {});
    }
};

exports.info = {
    name: "updatebans",
    description: "Scan the entire server and enforce any bans that exist in the global ban database. (Owner only)"
};