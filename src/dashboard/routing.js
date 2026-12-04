const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const ipaddr = require('ipaddr.js');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { id, flag, recordId, evidenceURL, RequestError, log } = require('../security');
const { rateLimit } = require('../db');
const { isBanned, isStaff, submit, changeBan } = require('../moderation');
const { guildSettings, requireGuildOwner, validateLogging, inviteURL } = require('../discord-access');
const { postReview, postBan } = require('../notifications');
const { sessionMiddleware, requireAuth, requireCsrf } = require('./session');
const { oauth } = require('./oauth');

const listSize = 50;
const banFields = 'banid, userid, active, reason, proof, bannedby, COALESCE(CAST(banned_at AS CHAR), bannedat) AS bannedat';
const beforeId = value => value === undefined ? 2147483648 : recordId(value);

function pageLimit(value) {
    if (value === undefined) return listSize;
    const count = recordId(value);
    if (count > 100) throw new RequestError(400, 'Limit must be between 1 and 100.');
    return count;
}

function ipSubject(req) {
    const address = ipaddr.process(req.ip);
    return address.kind() === 'ipv6' ? address.parts.slice(0, 4).join(':') : address.toString();
}

function createApp(client, db, { fetch = globalThis.fetch, now = Date.now } = {}) {
    const app = express();
    const { website, limits } = client.config;
    const discordOAuth = oauth(db, website, fetch, now);
    app.disable('x-powered-by');
    app.set('trust proxy', website.trustedProxies.length ? website.trustedProxies : false);
    app.set('views', path.join(__dirname, 'views'));
    app.set('view engine', 'ejs');
    app.locals.config = { themeColor: client.config.themeColor, website: {
        siteName: website.siteName, siteSlogan: website.siteSlogan, siteFooter: website.siteFooter,
        siteDescription: website.siteDescription,
    } };

    app.use(helmet({
        strictTransportSecurity: website.production ? undefined : false,
        referrerPolicy: { policy: 'no-referrer' },
        contentSecurityPolicy: { directives: {
            defaultSrc: ["'self'"], scriptSrc: ["'self'"],
            styleSrc: ["'self'", 'https://fonts.googleapis.com', 'https://use.fontawesome.com'],
            styleSrcAttr: ["'none'"], fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://use.fontawesome.com'],
            imgSrc: ["'self'", 'https://cdn.discordapp.com'], connectSrc: ["'self'"],
            frameAncestors: ["'none'"], formAction: ["'self'"],
            upgradeInsecureRequests: website.production ? [] : null,
        } },
    }));
    app.get('/assets/bootstrap.min.css', (req, res) => res.sendFile(require.resolve('bootstrap/dist/css/bootstrap.min.css')));
    app.get('/assets/bootstrap.bundle.min.js', (req, res) => res.sendFile(require.resolve('bootstrap/dist/js/bootstrap.bundle.min.js')));
    app.get('/assets/theme.css', (req, res) => res.type('css').send(
        '.themeColor,.hoverA:hover{color:' + client.config.themeColor + ' !important}'));
    app.use('/assets', express.static(path.join(__dirname, 'public/assets'), { index: false }));
    app.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (/^multipart\//i.test(req.get('content-type') || '')) {
            throw new RequestError(415, 'This service does not accept uploads.');
        }
        next();
    });
    app.use(express.urlencoded({ extended: false, limit: '12kb', parameterLimit: 20 }));
    app.use(express.json({ limit: '12kb', strict: true }));
    app.use(sessionMiddleware(db, website, now));

    const limit = (bucket, byAccount = false) => async (req, res, next) => {
        const subject = byAccount ? req.session.user.id : ipSubject(req);
        const scope = byAccount && ['report', 'appeal'].includes(bucket) ? 'submission:' : 'web:';
        await rateLimit(db, scope + bucket, subject, limits[bucket], now());
        next();
    };

    const requireStaff = async (req, res, next) => {
        if (!await isStaff(db, req.session.user.id)) throw new RequestError(403, 'This operation requires database staff access.');
        next();
    };
    const csrf = requireCsrf(website.domain);
    const authenticate = [requireAuth, limit('account', true)];
    const requireGuild = async (req, res, next) => {
        req.managedGuild = await requireGuildOwner(client, req.params.guildid, req.session.user.id);
        next();
    };

    app.get('/', async (req, res) => {
        const { count } = await db.one('SELECT COUNT(*) AS count FROM bannedusers WHERE active = 1');
        res.render('index', { guildcount: client.guilds.cache.size.toLocaleString(), bancount: Number(count).toLocaleString(),
            usercount: client.users.cache.size.toLocaleString() });
    });

    app.get('/auth/discord', limit('auth'), discordOAuth.start);
    app.get('/auth/discord/callback', limit('auth'), discordOAuth.callback);
    app.post('/auth/logout', requireAuth, csrf, discordOAuth.logout);

    app.get('/search', (req, res) => res.render('search', { response: false }));
    const validateLookup = (req, res, next) => {
        req.lookupId = id(req.method === 'POST' ? req.body?.userid : req.params.userid);
        next();
    };
    app.post('/backend/search', validateLookup, limit('search'), async (req, res) => {
        const userId = req.lookupId;
        res.render('search', { response: true, userId, active: await isBanned(db, userId) });
    });
    app.get(['/api/checkuser/:userid', '/firewallgg/checkuser/:userid'], validateLookup, limit('search'), async (req, res) => {
        const userId = req.lookupId;
        const active = await isBanned(db, userId);
        res.json(active ? { active, userid: userId } : { active });
    });
    app.get('/api', (req, res) => res.render('api'));
    const exportPage = async (req, res) => {
        const cursor = beforeId(req.query.before);
        const count = pageLimit(req.query.limit);
        const rows = req.params.userid
            ? await db.run(`SELECT ${banFields} FROM bannedusers WHERE userid = ? AND banid < ? ORDER BY banid DESC LIMIT ?`,
                [id(req.params.userid), cursor, count + 1])
            : await db.run(`SELECT ${banFields} FROM bannedusers WHERE banid < ? ORDER BY banid DESC LIMIT ?`, [cursor, count + 1]);
        const items = rows.slice(0, count).map(row => ({ ...row, active: Boolean(row.active), proof: evidenceURL(row.proof) }));
        res.json({ items, nextBefore: rows.length > count ? items.at(-1).banid : null });
    };
    app.get(['/api/fetchallbans', '/api/banhistory/:userid'], authenticate, requireStaff, limit('search'), exportPage);

    app.get('/report', authenticate, (req, res) => res.render('report'));
    app.get('/appeal', authenticate, async (req, res) => {
        if (!await isBanned(db, req.session.user.id)) throw new RequestError(403, 'You must have an active ban to appeal.');
        res.render('appeal');
    });
    for (const kind of ['report', 'appeal']) {
        app.post('/backend/create/' + kind, authenticate, csrf, limit(kind, true), async (req, res) => {
            const entry = await submit(db, kind, req.session.user.id, {
                userId: req.body?.userid, reason: req.body?.reason, proof: req.body?.proof,
            });
            await postReview(client, kind, entry);
            res.redirect(303, `/${kind}s/${entry.recordId}`);
        });
    }

    app.get('/reports', authenticate, async (req, res) => {
        const rows = await db.run(`SELECT reportid, userid, status FROM reports WHERE reportedby = ? AND reportid < ?
            ORDER BY reportid DESC LIMIT ?`, [req.session.user.id, beforeId(req.query.before), listSize + 1]);
        res.render('reports', { reports: rows.slice(0, listSize), nextBefore: rows.length > listSize ? rows[listSize - 1].reportid : null });
    });
    app.get('/reports/:reportid', authenticate, async (req, res) => {
        const report = await db.one(`SELECT reportid, userid, status, reason, proof, decision_reason FROM reports
            WHERE reportid = ? AND reportedby = ?`, [recordId(req.params.reportid), req.session.user.id]);
        if (!report) throw new RequestError(403, 'You can only view your own reports.');
        const links = (report.proof || '').split(/\s+/).slice(0, 5).map(evidenceURL).filter(Boolean);
        res.render('reportview', { report, links });
    });
    app.get('/appeals/:appealid', authenticate, async (req, res) => {
        const appeal = await db.one(`SELECT appealid, userid, status, reason, decision_reason FROM appeals
            WHERE appealid = ? AND userid = ?`, [recordId(req.params.appealid), req.session.user.id]);
        if (!appeal) throw new RequestError(403, 'You can only view your own appeals.');
        res.render('appealview', { appeal });
    });
    app.get('/account', authenticate, async (req, res) => {
        const user = req.session.user;
        const [staff, banned, rows] = await Promise.all([
            isStaff(db, user.id), isBanned(db, user.id),
            db.run(`SELECT appealid, userid, status FROM appeals WHERE userid = ? AND appealid < ? ORDER BY appealid DESC LIMIT ?`,
                [user.id, beforeId(req.query.before), listSize + 1]),
        ]);
        const guilds = user.guilds.map(guild => {
            const installed = client.guilds.cache.has(guild.id);
            return { data: guild, button: installed ? 'Manage Guild' : 'Invite Me', btn: installed ? 'btn-primary' : 'btn-success',
                link: installed ? '/guild/' + guild.id : inviteURL(client.user.id), target: installed ? '_self' : '_blank',
                style: installed ? 'guild-manage' : 'guild-invite', imgstyle: installed ? 'imgguildstyle-manage' : 'imgguildstyle-invite' };
        });
        res.render('account', { isStaff: staff, banned, guilds, myAppeals: rows.slice(0, listSize),
            nextBefore: rows.length > listSize ? rows[listSize - 1].appealid : null });
    });

    app.get('/guild/:guildid', authenticate, requireGuild, async (req, res) => {
        const guild = req.managedGuild;
        const settings = await db.one('SELECT guildid, autobans, autounbans, logging FROM guilds WHERE guildid = ?', [guild.id]) ||
            { guildid: guild.id, autobans: 0, autounbans: 0, logging: 'none' };
        const [cached, bot] = await Promise.all([guild.channels.fetch(), guild.members.fetchMe({ force: true })]);
        const channels = cached.filter(channel => channel?.guildId === guild.id &&
            [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) &&
            channel.permissionsFor(bot)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]));
        res.render('guild', { guild: settings, channels: [...channels.values()],
            selectedChan: { id: channels.has(settings.logging) ? settings.logging : 'none' } });
    });
    app.post('/backend/guild/update/:guildid', authenticate, csrf, requireGuild, async (req, res) => {
        const guild = req.managedGuild;
        const autobans = flag(req.body?.autobans);
        const autounbans = flag(req.body?.autounbans);
        const logging = await validateLogging(guild, req.body?.logging);
        await guildSettings(db, guild.id);
        await db.run('UPDATE guilds SET autobans = ?, autounbans = ?, logging = ? WHERE guildid = ?',
            [autobans, autounbans, logging, guild.id]);
        res.redirect(303, '/guild/' + guild.id);
    });

    app.get('/staff', authenticate, requireStaff, async (req, res) => {
        const rows = await db.run(`SELECT ${banFields} FROM bannedusers WHERE active = 1 AND banid < ? ORDER BY banid DESC LIMIT ?`,
            [beforeId(req.query.before), listSize + 1]);
        const bans = rows.slice(0, listSize).map(ban => ({ ...ban, proof: evidenceURL(ban.proof) }));
        res.render('staff', { bans, nextBefore: rows.length > listSize ? bans.at(-1).banid : null });
    });
    app.post('/backend/bans/add', authenticate, csrf, requireStaff, async (req, res) => {
        if (req.body?.confirm !== 'yes') throw new RequestError(400, 'Confirm the global ban.');
        const ban = await changeBan(db, req.session.user.id, req.body.userid, true, req.body);
        await postBan(client, db, ban, true);
        res.redirect(303, '/staff');
    });
    app.post('/backend/bans/remove/:userid', authenticate, csrf, requireStaff, async (req, res) => {
        if (req.body?.confirm !== 'yes') throw new RequestError(400, 'Confirm removal of the global ban.');
        const ban = await changeBan(db, req.session.user.id, req.params.userid, false, { expectedBanId: recordId(req.body.banid) });
        await postBan(client, db, ban, false);
        res.redirect(303, '/staff');
    });
    app.get('/backend/bans/remove/:userid', (req, res) => {
        res.set('Allow', 'POST');
        throw new RequestError(405, 'Use the staff panel to remove a global ban.');
    });

    app.get('/discord', (req, res) => res.redirect('https://github.com/itz-hyperz'));
    app.get('/hyperz', (req, res) => res.redirect('https://github.com/itz-hyperz'));
    app.use((req, res) => res.status(404).render('404'));

    app.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        const status = error instanceof RequestError ? error.status
            : error.type === 'entity.too.large' || error.type === 'parameters.too.many' ? 413
                : error.type === 'entity.parse.failed' || error instanceof URIError ? 400
                    : error.status === 415 ? 415 : 500;
        const message = error instanceof RequestError ? error.message : {
            500: 'The request could not be completed.', 400: 'Invalid request.', 413: 'Request body is too large.',
            415: 'Unsupported request content.',
        }[status];
        if (status === 500) log('dashboard_request_failed', error, { method: req.method, route: req.route?.path });
        if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
        if (req.path.startsWith('/api/') || req.path.startsWith('/firewallgg/')) return res.status(status).json({ error: message });
        return res.status(status).render('error', { error: message, status });
    });

    return app;
}

module.exports = { createApp };
