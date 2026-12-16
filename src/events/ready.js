const { readdirSync } = require('fs');
const { join } = require('path');
const chalk = require('chalk');
const ms = require('ms');
const { MessageEmbed } = require('discord.js');
module.exports = async(client, con, ready) => {
    // Presence Settings
    setInterval(async () => {
        try {
            await con.query(`SELECT * FROM bannedusers WHERE active=true`, async function (err, bans) {
                let presence = client.config.presence;
                await client.user.setPresence({
                activities: [
                    {
                    name: presence.name.replaceAll(/{users}/g, client.users.cache.size.toLocaleString()).replaceAll(/{guilds}/g, `${client.guilds.cache.size.toLocaleString()}`).replaceAll(/{bans}/g, bans.length.toLocaleString()),
                    type: presence.type,
                    },
                ],
                status: presence.status,
                });
            });
        } catch(e) {}
    }, 60000);
    resetAPIKeys()
    setInterval(function() {
        resetAPIKeys()
    }, 3600000) // hourly reset
    // await con.query(`SELECT * FROM guilds`, async (err, row) => {
    //     if(err) throw err;
    //     if(!row[0]) return;
    //     const sourceChannel = await client.channels.fetch(client.config.mainFeedLogs).catch(e => {});
    //     let count = 0;
    //     row.forEach(async function(guild) {
    //         count++;
    //         if(guild.logging == 'none') return;
    //         await sourceChannel.addFollower(guild.logging, 'Changing Logging Channel');
    //         console.log(`Updated Logging Channel for ${guild.guildid} to ${guild.logging} (${count}/${row.length})`);
    //     });
    // });
    // DB Ping
    // setInterval(async () => {
    //     await con?.ping();
    // }, ms('24m'));
    // Check DB for Guilds
    await Promise.all(
        client.guilds.cache.map(guild => client.utils.guildAdd(client, con, guild.id))
    );
    // Load Slash Commands
    const commands = readdirSync(join(__dirname, `../`, `commands/slash`));
    for (let command of commands) {
        let cmd = require(`../commands/slash/${command}`);
        if (cmd.program && !client.program) continue;
        if (cmd.info.name) {
            client.application?.commands.create(cmd.info).catch(e => {
                console.log(e)
            })
        } else {
            console.log(`No help name or additional info found for slash command: ${command}`);
        }
    };
    console.log(`${chalk.green('[Invite Link]')} ${chalk.white(`https://discord.com/api/oauth2/authorize?client_id=${client.user.id}&permissions=8&scope=bot%20applications.commands`)}`)

    function resetAPIKeys() {
        con.query(`UPDATE apikeys SET recentuses = 0`, function(err, row) { // Reset API keys on restart
            if(err) {
                console.log('API KEY RESET ERROR')
                console.log(err);
            }
        });
    };

};
