const { isIP } = require('node:net');
const mysql = require('mysql');
const database = require('./database');
const organizations = require('./organizations');
const verification = require('./verification');
const discordAdapter = require('./discord');
const { notifications } = require('./notifications');
const { assertSchema } = require('./schema');
const programHttp = require('./http');
const { registerCommands, errorDetails } = require('./register-commands');
const { HOUR, httpsUrl, discordId, isDiscordId } = require('./validation');

function readSettings(config, env = process.env) {
    if (env.PTD_PROGRAM_ENABLED !== '1') return null;
    if (!Array.isArray(config.botOwners) || !config.botOwners.length || !config.botOwners.every(isDiscordId)) {
        throw new Error('Configure botOwners with the designated PTD administrator Discord IDs before enabling the program.');
    }
    const origin = new URL(httpsUrl(config.website.domain)).origin;
    if (new URL(config.website.domain).href !== origin + '/') throw new Error('Configure website.domain as an HTTPS origin.');
    if (Buffer.byteLength(env.PTD_SESSION_SECRET || '') < 32) throw new Error('Set a random PTD_SESSION_SECRET of at least 32 bytes.');
    const retentionDays = Number(env.PTD_PROGRAM_RETENTION_DAYS || 30);
    if (!Number.isInteger(retentionDays) || retentionDays < 2 || retentionDays > 90) {
        throw new Error('PTD_PROGRAM_RETENTION_DAYS must be an integer between 2 and 90.');
    }
    const logoOrigins = new Set([origin, ...(env.PTD_PROGRAM_LOGO_ORIGINS || '').split(',')
        .map(value => value.trim()).filter(Boolean).map(value => new URL(httpsUrl(value)).origin)]);
    const proxyIps = (env.PTD_PROGRAM_TRUSTED_PROXY_IPS || '').split(',').map(value => value.trim()).filter(Boolean);
    if (!proxyIps.every(ip => isIP(ip) && !ip.includes('%'))) {
        throw new Error('PTD_PROGRAM_TRUSTED_PROXY_IPS must contain only individual IPv4 or IPv6 addresses.');
    }
    return {
        origin, logoOrigins, retentionDays, sessionSecret: env.PTD_SESSION_SECRET,
        trustedProxies: ['loopback', ...new Set(proxyIps)],
        documentation: env.PTD_PROGRAM_DOCS_URL ? httpsUrl(env.PTD_PROGRAM_DOCS_URL) : origin + '/program/guide',
        support: env.PTD_PROGRAM_SUPPORT_URL ? httpsUrl(env.PTD_PROGRAM_SUPPORT_URL) : null,
        inquiries: env.PTD_PROGRAM_INQUIRY_URL ? httpsUrl(env.PTD_PROGRAM_INQUIRY_URL) : null,
        ownerChannel: env.PTD_PROGRAM_OWNER_CHANNEL ? discordId(env.PTD_PROGRAM_OWNER_CHANNEL) : null
    };
}

async function start(client, app) {
    const settings = readSettings(client.config);
    if (!settings) return null;
    const pool = mysql.createPool({ ...client.config.database, charset: 'UTF8MB4_UNICODE_CI' });
    const db = database(pool);
    try {
        await assertSchema(db.query);
        configure(client, app, db, settings);
        return pool;
    } catch (error) {
        pool.end();
        throw error;
    }
}

function configure(client, app, db, settings) {
    const discord = discordAdapter(client);
    const owners = client.config.botOwners;
    const orgs = organizations(db, discord, settings, owners);
    const checks = verification(db, orgs, discord, settings);
    const outbox = notifications(db, orgs, discord, settings, owners, () => client.user.id);
    const program = { db, settings, orgs, checks, outbox };
    app.use(programHttp({ config: client.config, program }));
    client.program = program;
    registerCommands(client).catch(error => {
        console.error('[PTD Program] Could not start Discord command registration. ' + errorDetails(error));
    });
    const background = (name, action) => () => action().catch(() => console.error('[PTD Program] ' + name + ' failed.'));
    const delivery = background('Notification delivery', outbox.deliver);
    const cleanup = background('Retention cleanup', checks.prune);
    const onReady = () => {
        delivery();
        cleanup();
        setInterval(delivery, 5000).unref();
        setInterval(cleanup, HOUR).unref();
    };
    if (client.isReady()) onReady();
    else client.once('ready', onReady);
}

module.exports = { start, readSettings };
