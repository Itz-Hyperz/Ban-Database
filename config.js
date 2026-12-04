const ipaddr = require('ipaddr.js');
const { readFileSync } = require('node:fs');
const { isId } = require('./src/security');

function required(env, name) {
    const value = env[name];
    if (typeof value !== 'string' || !value.trim() || /^YOUR_|^REPLACE_/i.test(value)) {
        throw new Error(`Set ${name} in the environment.`);
    }
    return value;
}

function integer(env, name, fallback, min, max) {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
        throw new Error(`${name} must be an integer between ${min} and ${max}.`);
    }
    return Number(value);
}

function enabled(env, name) {
    if (env[name] === undefined || env[name] === 'false') return false;
    if (env[name] === 'true') return true;
    throw new Error(`${name} must be true or false.`);
}

function databaseConfig(env, migration = false) {
    const host = required(env, 'DB_HOST');
    const user = required(env, migration ? 'DB_MIGRATION_USER' : 'DB_USER');
    if (!migration && user.toLowerCase() === 'root') throw new Error('DB_USER must be a dedicated runtime account.');
    const password = required(env, migration ? 'DB_MIGRATION_PASSWORD' : 'DB_PASSWORD');
    const database = required(env, 'DB_NAME');
    const tls = enabled(env, 'DB_TLS');
    if (!tls && !['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Remote database connections require DB_TLS=true.');
    let ssl;
    if (tls) {
        try {
            ssl = { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2',
                ...(env.DB_TLS_CA_FILE ? { ca: readFileSync(env.DB_TLS_CA_FILE) } : {}) };
        } catch {
            throw new Error('Cannot read DB_TLS_CA_FILE.');
        }
    }
    return {
        host, user, password, database, ssl, charset: 'utf8mb4',
        port: integer(env, 'DB_PORT', 3306, 1, 65535), timezone: 'Z', dateStrings: true,
        connectTimeout: 5000
    };
}

function discordId(env, name, optional = false) {
    if (optional && !env[name]) return null;
    if (!isId(env[name])) throw new Error(`${name} must be a Discord snowflake string.`);
    return env[name];
}

function loadConfig(env = process.env) {
    const botOwners = required(env, 'BOT_OWNERS').split(',').map(value => value.trim());
    if (!botOwners.every(isId)) throw new Error('BOT_OWNERS must contain comma-separated Discord snowflake strings.');
    const production = env.NODE_ENV === 'production';
    const website = { enabled: enabled(env, 'DASHBOARD_ENABLED'), production };
    if (website.enabled) {
        try {
            const url = new URL(required(env, 'DASHBOARD_URL'));
            const protocols = production ? ['https:'] : ['https:', 'http:'];
            if (!protocols.includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
                url.search || url.hash) throw new Error();
            website.domain = url.origin;
        } catch {
            throw new Error('Set DASHBOARD_URL to the dashboard origin. Production requires HTTPS.');
        }
        website.oauthId = discordId(env, 'DISCORD_OAUTH_ID');
        website.oauthToken = required(env, 'DISCORD_OAUTH_SECRET');
        const secret = required(env, 'SESSION_SECRET');
        const decoded = Buffer.from(secret, 'base64url');
        if (decoded.length < 32 || decoded.toString('base64url') !== secret || new Set(decoded).size < 16) {
            throw new Error('SESSION_SECRET must encode at least 32 random bytes as unpadded base64url.');
        }
        website.sessionSecret = secret;
        website.idleMs = integer(env, 'SESSION_IDLE_SECONDS', 1800, 1, 86400) * 1000;
        website.absoluteMs = integer(env, 'SESSION_ABSOLUTE_SECONDS', 28800, 1, 604800) * 1000;
        if (website.idleMs > website.absoluteMs) throw new Error('SESSION_IDLE_SECONDS exceeds SESSION_ABSOLUTE_SECONDS.');
        // Accept only explicit proxy addresses or CIDRs. Never trust arbitrary forwarded headers.
        website.trustedProxies = env.TRUSTED_PROXIES?.split(',').map(value => value.trim()) || [];
        for (const proxy of website.trustedProxies) {
            try {
                if (proxy.includes('/')) {
                    const [address, bits] = ipaddr.parseCIDR(proxy);
                    if (!bits || (address.kind() === 'ipv6' && address.isIPv4MappedAddress() && bits <= 96)) throw new Error();
                } else {
                    ipaddr.parse(proxy);
                }
            } catch {
                throw new Error('TRUSTED_PROXIES must list explicit proxy IP addresses or CIDRs.');
            }
        }
    }
    const themeColor = env.THEME_COLOR || '#FFFFFF';
    if (!/^#[0-9a-f]{6}$/i.test(themeColor)) throw new Error('THEME_COLOR must be a six-digit hex color.');
    return {
        token: required(env, 'DISCORD_BOT_TOKEN'), botOwners, database: databaseConfig(env),
        themeColor, aboutServer: env.BOT_DESCRIPTION || 'A shared Discord moderation database.',
        port: integer(env, 'PORT', 3000, 1, 65535),
        guildLogs: discordId(env, 'GUILD_LOG_CHANNEL', true),
        reportLogs: discordId(env, 'REPORT_LOG_CHANNEL', true),
        appealLogs: discordId(env, 'APPEAL_LOG_CHANNEL', true),
        commands: { ephemeral: enabled(env, 'EPHEMERAL_COMMANDS') },
        debugmode: enabled(env, 'DEBUG'),
        limits: {
            search: integer(env, 'RATE_SEARCH_PER_MINUTE', 30, 1, 10000),
            auth: integer(env, 'RATE_AUTH_PER_MINUTE', 15, 1, 10000),
            account: integer(env, 'RATE_ACCOUNT_PER_MINUTE', 120, 1, 10000),
            report: integer(env, 'RATE_REPORT_PER_MINUTE', 4, 1, 10000),
            appeal: integer(env, 'RATE_APPEAL_PER_MINUTE', 4, 1, 10000),
            discord: integer(env, 'RATE_DISCORD_PER_MINUTE', 15, 1, 10000),
        },
        website: {
            ...website, siteName: env.SITE_NAME || 'Ban DB', siteSlogan: env.SITE_SLOGAN || 'Ban DB | Better Security',
            siteFooter: env.SITE_FOOTER || 'BanDB Project',
            siteDescription: env.SITE_DESCRIPTION || 'A shared Discord moderation database.',
        },
    };
}

module.exports = { loadConfig, databaseConfig };
