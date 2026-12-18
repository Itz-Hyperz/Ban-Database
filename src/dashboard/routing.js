const passport = require('passport');
const multer = require('multer');
const bodyParser = require('body-parser');
const session  = require('express-session');
const express = require("express");
const DiscordStrategy = require('passport-discord-faxes').Strategy;
const { promisify } = require('node:util');
const backend = require('./backend.js');

module.exports = async function(client, con, app) {

    // Discord Login Passport
    passport.serializeUser(function(user, done) { done(null, user) });
    passport.deserializeUser(function(obj, done) { done(null, obj) });
    passport.use(new DiscordStrategy({
        clientID: client.config.website.oauthId,
        clientSecret: client.config.website.oauthToken,
        callbackURL: `${(client.config.website.domain.endsWith('/') ? client.config.website.domain.slice(0, -1) : client.config.website.domain)}/auth/discord/callback`,
        scope: ['identify', 'guilds', 'email'],
        prompt: 'consent'
    }, function(accessToken, refreshToken, profile, done) {
        process.nextTick(function() {
            return done(null, profile);
        });
    }));

    const dashboardSession = session({
        secret: 'keyboard cat',
        resave: false,
        saveUninitialized: false,
        cookie: {maxAge: 31556952000},
    });
    const initializePassport = passport.initialize();
    const restorePassportSession = passport.session();
    if (process.env.PTD_PROGRAM_ENABLED === '1') {
        require('../program/http').mountWebsite(app, client, [dashboardSession, initializePassport, restorePassportSession]);
    }

    // Express App Initialization
    var multerStorage = multer.memoryStorage()
    app.use(multer({ storage: multerStorage }).any());
    app.use(bodyParser.urlencoded({ extended: false }))
    app.use(dashboardSession);
    app.use(express.json());
    app.use(initializePassport);
    app.use(restorePassportSession);
    app.use(express.static('public'));
    app.get('/assets/theme.css', (req, res) => {
        const configuredColor = client.config.themeColor;
        const accent = /^#[\da-f]{6}$/i.test(configuredColor) ? configuredColor : '#2b98e0';
        const [red, green, blue] = accent.slice(1).match(/../g).map(channel => {
            const srgb = parseInt(channel, 16) / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        });
        const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        const foreground = luminance > 0.179 ? '#000' : '#fff';
        res.type('css').send(`:root { --accent: ${accent}; --accent-foreground: ${foreground}; }`);
    });
    app.use('/assets', express.static(__dirname + '/public/assets'))
    app.use('/evidence', express.static(__dirname + '/public/evidence'))
    app.set('views', `${__dirname}/views`);
    app.set('view engine', 'ejs');
    global.logoURL = client.user.avatarURL({ dynamic: true });


    // Main Routing
    app.get('/', async function(req, res) {
        await con.query(`SELECT * FROM bannedusers WHERE active=true`, async (err, row) => {
            if(err) throw err;
            res.render('index.ejs', { config: client.config, guildcount: client.guilds.cache.size.toLocaleString(), bancount: row.length.toLocaleString() || 0, usercount: client.users.cache.size.toLocaleString() });
        });
    });

    app.get('/search', async function(req, res) {
        res.render('search.ejs', { config: client.config, response: false, bans: [], searchedId: null });
    });

    // app.get('/search', async function(req, res) {
    //     res.render('search.ejs', { config: client.config, response: false });
    // });

    app.get('/report', backend.checkAuth, async function(req, res) {
        res.render('report.ejs', { config: client.config });
    });

    app.get('/reports', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM reports WHERE reportedby="${req.session.passport.user.id}" ORDER BY reportid DESC`, async function(err, row) {
            if(err) throw err;
            const reports = row || [];
            res.render('reports.ejs', { config: client.config, reports: reports });
        });
    });

    app.get('/reports/:reportid', backend.checkAuth, async function(req, res) {
        if(!req.params.reportid || isNaN(Number(req.params.reportid))) return res.redirect('/reports');
        const reportId = Number(String(req.params.reportid).replaceAll("'", "").replaceAll('"', '').replaceAll("`", ""));
        await con.query(`SELECT * FROM reports WHERE reportid=${reportId} AND reportedby="${req.session.passport.user.id}"`, async function(err, row) {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You can only view reports that you submitted." });
            res.render('reportview.ejs', { config: client.config, report: row[0] });
        });
    });

    app.get('/appeal', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM bannedusers WHERE userid="${req.session.passport.user.id}" AND active=true`, async function(err, row) {
            if(err) throw err;
            if(row[0]) {
                res.render('appeal.ejs', { config: client.config, error: null });
            } else {
                res.render('403.ejs', { config: client.config, error: "You must be banned in order to create an appeal." });
            };
        });
    });
    
    app.get('/appeals/:appealid', backend.checkAuth, function(req, res, next) {
        if(!req.params.appealid || isNaN(Number(req.params.appealid))) return res.redirect('/account');
        const appealId = Number(req.params.appealid);
        con.query('SELECT * FROM appeals WHERE appealid = ? AND userid = ?', [appealId, req.session.passport.user.id], (err, row) => {
            if(err) return next(err);
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You can only view appeals that you submitted." });
            res.render('appealview.ejs', {
                config: client.config, appeal: row[0], submitted: req.query.submitted === '1'
            });
        });
    });

    app.get('/apikeys', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM apikeys WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You currently have no API keys. Please contact support to have one created." });
            let apikeys = row || [];
            res.render('apikeys.ejs', { config: client.config, apikeys: apikeys });
        });
    });

    app.get('/staff', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You are not a member of the staff team in this database." });
            await con.query(`SELECT * FROM bannedusers WHERE active=true`, async function(err, row) {
                if(err) throw err;
                let bans = row || [];
                await con.query(`SELECT * FROM apikeys`, async function(err, row) {
                    if(err) throw err;
                    let apikeys = row || [];
                    res.render('staff.ejs', { currentUserId: req.session.passport.user.id, config: client.config, bans: bans, apikeys: apikeys });
                });
            });
        });
    });

    app.get('/account', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            let staff;
            if(row[0]) {
                staff = true;
            } else {
                staff = false;
            };
            await con.query(`SELECT * FROM appeals WHERE userid="${req.session.passport.user.id}"`, async function(err, row) {
                if(err) throw err;
                let myAppeals = row || [];
                await con.query(`SELECT * FROM bannedusers WHERE userid="${req.session.passport.user.id}" AND active=true`, async function(err, row) {
                    if(err) throw err;
                    let guilds = [];
                    await req.session.passport.user.guilds.forEach(async function(guild) {
                        if(guild.owner) {
                            let check = await client.guilds.cache.get(guild.id);
                            if(!check) {
                                let j = {
                                    button: "Invite Me",
                                    style: "guild-invite",
                                    imgstyle: "imgguildstyle-invite",
                                    btn: "btn-success",
                                    target: "_blank",
                                    link: `https://discord.com/api/oauth2/authorize?client_id=${client.user.id}&permissions=8&scope=bot%20applications.commands`,
                                    data: guild
                                };
                                guilds.push(j);
                            } else {
                                let j = {
                                    button: "Manage Guild",
                                    style: "guild-manage",
                                    imgstyle: "imgguildstyle-manage",
                                    btn: "btn-primary",
                                    target: "",
                                    link: `/guild/${guild.id}`,
                                    data: guild
                                };
                                guilds.push(j);
                            };
                        };
                    });
                    if(row[0]) { 
                        res.render('account.ejs', { config: client.config, isStaff: staff, guilds: guilds, banned: true, ban: row[0], myAppeals: myAppeals });
                    } else {
                        res.render('account.ejs', { config: client.config, isStaff: staff, guilds: guilds, banned: false, myAppeals: myAppeals });
                    };
                });
            });
        });
    });

    app.get('/guild/:guildid', backend.checkAuth, async function(req, res) {
        if(!req.params.guildid) return res.redirect('/account');
        let check = await client.guilds.cache.get(req.params.guildid);
        if(!check) return res.redirect(`https://discord.com/api/oauth2/authorize?client_id=${client.user.id}&permissions=8&scope=bot%20applications.commands`);
        let auth = false;
        await req.session.passport.user.guilds.forEach(async function(guild) {
            if(guild.id == req.params.guildid && guild.owner == true) {
                auth = true;
            };
        });
        if(!auth) return res.redirect('/account');
        req.params.guildid = await req.params.guildid.replaceAll("'", "").replaceAll('"', '').replaceAll("`", "");
        await con.query(`SELECT * FROM guilds WHERE guildid="${req.params.guildid}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.redirect(`https://discord.com/api/oauth2/authorize?client_id=${client.user.id}&permissions=8&scope=bot%20applications.commands`);
            let selectedChan = {
                id: row[0].logging,
                name: "Not Selected..."
            };
            let channels = [];
            await check.channels.cache.forEach(function(channel) {
                if(channel.type == "GUILD_TEXT") {
                    if(channel.id == row[0].logging) selectedChan.name = channel.name;
                    let j = {
                        name: channel.name,
                        id: channel.id
                    };
                    channels.push(j);
                }
            });
            res.render('guild.ejs', { config: client.config, guild: row[0], channels: channels, selectedChan: selectedChan });
        });
    });

    app.post('/backend/guild/update/:guildid', backend.checkAuth, async function(req, res) {
        if(!req.params.guildid) return res.redirect('/account');
        let check = await client.guilds.cache.get(req.params.guildid);
        if(!check) return res.redirect(`https://discord.com/api/oauth2/authorize?client_id=${client.user.id}&permissions=8&scope=bot%20applications.commands`);
        let auth = false;
        await req.session.passport.user.guilds.forEach(async function(guild) {
            if(guild.id == req.params.guildid && guild.owner == true) {
                auth = true;
            };
        });
        if(!auth) return res.redirect('/account');
        req.params.guildid = await req.params.guildid.replaceAll("'", "").replaceAll('"', '').replaceAll("`", "");
        req.body.autobans = Number(await req.body.autobans.replaceAll("'", "").replaceAll('"', '').replaceAll("`", ""));
        req.body.autounbans = Number(await req.body.autounbans.replaceAll("'", "").replaceAll('"', '').replaceAll("`", ""));
        req.body.logging = await req.body.logging.replaceAll("'", "").replaceAll('"', '').replaceAll("`", "");
        if(isNaN(req.body.autobans) || isNaN(req.body.autounbans)) return res.redirect('/account');

        await con.query(`SELECT * FROM guilds WHERE guildid="${req.params.guildid}"`, async (err, row) => {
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
        await con.query(`UPDATE guilds SET logging="${req.body.logging}", autobans=${req.body.autobans}, autounbans=${req.body.autounbans} WHERE guildid="${req.params.guildid}"`, async (err, row) => {
            if(err) throw err;

            const sourceChannel = await client.channels.fetch(client.config.mainFeedLogs).catch(e => {});
            const targetChannelId = req.body.logging;

            if (sourceChannel && sourceChannel.type === 'GUILD_NEWS') {
                await sourceChannel.addFollower(targetChannelId, 'Changing Logging Channel');
            };

            await res.redirect('/account');
        });
    });

    app.post('/backend/search', async function(req, res) {
        let userid = await client.utils.sanitize(req.body.userid);
        if(!userid) return res.render('search.ejs', { config: client.config, response: false, bans: [], searchedId: null });
        await con.query(`SELECT * FROM bannedusers WHERE userid="${userid}" ORDER BY active DESC, banid DESC`, async function(err, row) {
            if(err) throw err;
            const bans = row || [];
            res.render('search.ejs', {
                config: client.config,
                response: true,
                bans: bans,
                searchedId: userid
            });
        });
    });

    // app.post('/backend/search', async function(req, res) {
    //     let userid = await client.utils.sanitize(req.body.userid);
    //     if(!userid) return res.render('search.ejs', { config: client.config, response: false });
    //     await con.query(`SELECT * FROM bannedusers WHERE userid="${userid}"`, async function(err, row) {
    //         if(err) throw err;
    //         let sorted = row.sort((a, b) => Number(b.active) - Number(a.active));
    //         let bans = sorted;
    //         if(!row.length) bans = [];
    //         res.render('search.ejs', { config: client.config, response: true, bans: bans });
    //     });
    // });

    app.post('/backend/bans/add', backend.checkAuth, async function(req, res) {
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You are not a member of the staff team in this database." });
            await client.utils.addBan(client, con, req.body.userid, req.body.reason, req.body.proof, req.session.passport.user.id);
            res.redirect('/staff');
        });
    });

    app.get('/backend/bans/remove/:userid', backend.checkAuth, async function(req, res) {
        if(!req.params.userid) return res.redirect('/staff');
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You are not a member of the staff team in this database." });
            await client.utils.removeBan(client, con, req.params.userid, req.session.passport.user.id);
            res.redirect('/staff');
        });
    });

    app.get('/backend/apikeys/remove/:apikey', backend.checkAuth, async function(req, res) {
        if(!req.params.apikey) return res.redirect('/staff');
        req.params.apikey = await client.utils.sanitize(req.params.apikey);
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You are not a member of the staff team in this database." });
            await con.query(`DELETE FROM apikeys WHERE apikey="${req.params.apikey}"`, function(err, row) {
                if(err) throw err;
            });
            res.redirect('/staff');
        });
    });

    app.post('/backend/create/apikey', backend.checkAuth, async function(req, res) {
        if(!req.body.userid) return res.redirect('/staff')
        req.body.userid = await client.utils.sanitize(req.body.userid);
        await con.query(`SELECT * FROM staff WHERE userid="${req.session.passport.user.id}"`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return res.render('403.ejs', { config: client.config, error: "You are not a member of the staff team in this database." });
            let newApiKey = await client.utils.random(36)
            await con.query(`INSERT INTO apikeys (apikey, userid, recentuses) VALUES ('${newApiKey}', '${req.body.userid}', 0)`, function(err, row) {
                if(err) throw err;
            });
            res.redirect('/staff')
        });
    });

    app.post('/backend/create/report', backend.checkAuth, async function(req, res) {
        let userid = await client.utils.sanitize(req.body.userid);
        let reason = await client.utils.sanitize(req.body.reason);
        let proof = await client.utils.sanitize(req.body.proof);

        let reporter = await client.users.fetch(req.session.passport.user.id)

        if(isNaN(userid)) return res.send(`Input: ${userid} is not a valid number. It should look like: \`123456789876543210\` so make sure your not including any text, spaces, or colons (:). If you are reporting multiple people, you need to make multiple reports.`).catch(e => {});
        let user = await client.users.fetch(userid)
        if(!user) return res.redirect('/report');

        await con.query(`INSERT INTO reports (status, userid, reason, proof, reportedby) VALUES (0, "${userid}", "${reason}", "${proof}", "${reporter.id}")`, async (err, row) => {
            if(err) throw err;
            let reportConfirmEmbed = new client.discord.MessageEmbed()
            .setColor(client.config.themeColor)
            .setTitle("Confirm Report")
            .setThumbnail(client.user.avatarURL({ dynamic: true }))
            .addFields(
                { name: "__Reporter Info__", value: `**User Tag:** ||${reporter.tag}||\n**User ID:** [\`${reporter.id}\`](https://discord.com/users/${reporter.id})`, inline: true },
                { name: "__Defendant Info__", value: `**User Tag:** ||${user.tag}||\n**User ID:** [\`${user.id}\`](https://discord.com/users/${user.id})`, inline: true },
                { name: "Reason for Report", value: `\`\`\`${reason}\`\`\``, inline: false },
                { name: "Provided Evidence", value: `${proof.replaceAll(" ", " \n")}`, inline: false },
            )
            .setFooter({ text: `Report ID: ${row.insertId}`, iconURL: client.user.avatarURL({ dynamic: true }) });
    
            let buttons = new client.discord.MessageActionRow()
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('acceptReport')
                    .setLabel(`Accept`)
                    .setStyle('SUCCESS')
            )
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('denyReport')
                    .setLabel(`Deny`)
                    .setStyle('DANGER')
            )
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('updateReviewing')
                    .setLabel(`Start Reviewing`)
                    .setStyle('SECONDARY')
            )
    
            await backend.post(client, reportConfirmEmbed, buttons, 'report').catch(e => {});
            res.redirect('/');
        });
    });

    app.post('/backend/create/appeal', backend.checkAuth, async function(req, res, next) {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.replaceAll('\r\n', '\n').trim() : '';
        if (!reason || reason.length > 1018) {
            return res.status(400).render('appeal.ejs', {
                config: client.config, error: 'Enter an appeal reason of 1 to 1,018 characters.'
            });
        }

        try {
            const user = await client.users.fetch(req.session.passport.user.id);
            if (!user) return res.redirect('/appeal');

            const query = promisify(con.query).bind(con);
            const { insertId } = await query('INSERT INTO appeals (status, userid, reason) VALUES (0, ?, ?)', [user.id, reason]);
            const appealEmbed = new client.discord.MessageEmbed()
                .setColor(client.config.themeColor)
                .setTitle('Confirm Appeal')
                .setThumbnail(client.user.avatarURL({ dynamic: true }))
                .addFields(
                    { name: '__Defendant Info__', value: `**User Tag:** ||${user.tag}||\n**User ID:** [\`${user.id}\`](https://discord.com/users/${user.id})`, inline: true },
                    { name: 'Reason', value: `\`\`\`${reason}\`\`\``, inline: false },
                )
                .setFooter({ text: `Appeal ID: ${insertId}`, iconURL: client.user.avatarURL({ dynamic: true }) });

            const buttons = new client.discord.MessageActionRow().addComponents(
                new client.discord.MessageButton().setCustomId('acceptAppeal').setLabel('Accept').setStyle('SUCCESS'),
                new client.discord.MessageButton().setCustomId('denyAppeal').setLabel('Deny').setStyle('DANGER')
            );
    
            await backend.post(client, appealEmbed, buttons, 'appeal').catch(e => {});
            return res.redirect(303, `/appeals/${insertId}?submitted=1`);
        } catch (error) {
            return next(error);
        }
    });

    // API Routing
    app.get('/api', async function(req, res) {
        res.render('api.ejs', { config: client.config });
    });

    app.get('/api/fetchallbans', async function(req, res) {
        let continueAPI = await checkApiKey(req);
        if(continueAPI.denied) return res.type('json').send(JSON.stringify(continueAPI, null, 4) + '\n');
        await con.query(`SELECT * FROM bannedusers`, async (err, row) => {
            if(err) throw err;
            let json_ = { 'denied': false };
            if(!row[0]) {
                // If the user is not banned
                json_.allBans = [];
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            } else {
                // If the user is banned
                json_.allBans = row;
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            };
        });
    });

    app.get('/api/checkuser/:userid', async function(req, res) {
        let continueAPI = await checkApiKey(req);
        if(continueAPI.denied) return res.type('json').send(JSON.stringify(continueAPI, null, 4) + '\n');
        if(!req?.params?.userid) return res.redirect('/');
        req.params.userid = await req.params.userid.replaceAll('`', '').replaceAll('"', '').replaceAll("'", "");
        await con.query(`SELECT * FROM bannedusers WHERE userid="${req?.params?.userid}" AND active=true`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) {
                // If the user is not banned
                let json_ = {
                    "active": false, // This means that the user is not banned
                }
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            } else {
                // If the user is banned
                let json_ = {
                    "denied": false,
                    "active": true,
                    "userid": row[0].userid,
                    "reason": row[0].reason,
                    "proof": row[0].proof || 'None provided...',
                    "staff": row[0].bannedby,
                    "time": row[0].bannedat
                }
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            };
        });
    });

    app.get('/api/banhistory/:userid', async function(req, res) {
        let continueAPI = await checkApiKey(req);
        if(continueAPI.denied) return res.type('json').send(JSON.stringify(continueAPI, null, 4) + '\n');
        if(!req?.params?.userid) return res.redirect('/');
        req.params.userid = await req.params.userid.replaceAll('`', '').replaceAll('"', '').replaceAll("'", "");
        await con.query(`SELECT * FROM bannedusers WHERE userid="${req?.params?.userid}"`, async (err, row) => {
            if(err) throw err;
            let json_ = { 'denied': false };
            if(!row[0]) {
                // If the user is not banned
                json_.banHistory = [];
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            } else {
                // If the user is banned
                json_.banHistory = row;
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            };
        });
    });

    // FierwallGG API
    app.get('/firewallgg/checkuser/:userid', async function(req, res) {
        if(!req?.params?.userid) return res.redirect('/');
        req.params.userid = await req.params.userid.replaceAll('`', '').replaceAll('"', '').replaceAll("'", "");
        await con.query(`SELECT * FROM bannedusers WHERE userid="${req?.params?.userid}" AND active=true`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) {
                // If the user is not banned
                let json_ = {
                    "active": false, // This means that the user is not banned
                }
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            } else {
                // If the user is banned
                let json_ = {
                    "active": true,
                    "userid": row[0].userid,
                    "reason": row[0].reason,
                    "proof": row[0].proof || 'None provided...',
                    "time": row[0].bannedat
                }
                return res.type('json').send(JSON.stringify(json_, null, 4) + '\n');
            };
        });
    });

    // Discord Authentication
    app.get('/auth/discord', passport.authenticate('discord'));
    app.get('/auth/discord/callback', (req, res, next) => {
        const destination = client.program && req.session?.programReturnTo;
        if (typeof destination === 'string' && destination.startsWith('/program/')) {
            // Passport regenerates the dashboard session during sign-in.
            res.locals.programReturnTo = destination;
            delete req.session.programReturnTo;
        }
        next();
    }, passport.authenticate('discord', {failureRedirect: '/'}), async function(req, res) {
        if (res.locals.programReturnTo) return res.redirect(res.locals.programReturnTo);
        req.session?.loginRef ? res.redirect(req.session.loginRef) : res.redirect('/');
        delete req.session?.loginRef
    });

    // Searched the redirects for the page (must be 1 before 404 page)
    client.config.website.redirects.forEach(element => {
        app.get(`/${element.name}`, (req, res) => {
            res.redirect(element.link);
        });
    });

    // MAKE SURE THIS IS LAST FOR 404 PAGE REDIRECT
    app.get('*', function(req, res){
        res.render('404.ejs');
    });

    async function checkApiKey(req) {
        if (!req.headers.authorization) return { denied: true, reason: 'no authorization header supplied in request.' };
        req.headers.authorization = await client.utils.sanitize(req.headers.authorization);
        return new Promise((resolve, reject) => {
            con.query(`SELECT * FROM apikeys WHERE apikey = ?`, [req.headers.authorization], (err, row) => {
                if (err) return reject(err);
                if (!row[0]) {
                    return resolve({
                        denied: true,
                        reason: 'authorization header found but key supplied is invalid.'
                    });
                }
                if (row[0].recentuses >= client.config.website.maxApiKeyUsageHourly) {
                    return resolve({
                        denied: true,
                        reason: 'supplied api key has reached its hourly limit.'
                    });
                }
                con.query(`UPDATE apikeys SET recentuses = recentuses + 1 WHERE apikey = ?`,[req.headers.authorization],(err) => {
                    if (err) return reject(err);
                    resolve({
                        denied: false,
                        reason: 'valid & usage updated.'
                    });
                });
            });
        });
    }

};
