const assert = require('node:assert/strict');
const test = require('node:test');
const { loadConfig, databaseConfig } = require('../config');
const { randomToken, id, evidenceURL, isOwner, log } = require('../src/security');

const configuredId = '18446744073709551615';
const env = {
    BOT_OWNERS: configuredId, DISCORD_BOT_TOKEN: 'fixture-bot-token',
    DB_HOST: '127.0.0.1', DB_USER: 'fixture-app', DB_PASSWORD: 'fixture-password', DB_NAME: 'bandb_fixture',
};
const dashboard = { ...env, DASHBOARD_ENABLED: 'true', DASHBOARD_URL: 'https://bandb.example.test',
    DISCORD_OAUTH_ID: configuredId, DISCORD_OAUTH_SECRET: 'fixture-oauth-credential', SESSION_SECRET: randomToken(),
    NODE_ENV: 'production',
};

test('runtime validates configured owners, Discord IDs, and separate database credentials', () => {
    const config = loadConfig(env);
    assert.deepEqual(config.botOwners, [configuredId]);
    assert.equal(isOwner(config, configuredId), true);
    assert.equal(isOwner(config, '704094587836301392'), false);
    assert.equal(config.debugmode, false);
    assert.throws(() => loadConfig({ ...env, BOT_OWNERS: undefined }), /BOT_OWNERS/);
    assert.throws(() => loadConfig({ ...env, BOT_OWNERS: 'invalid,' + configuredId }), /BOT_OWNERS/);
    assert.throws(() => loadConfig({ ...env, DB_USER: 'root' }), /dedicated runtime account/);
    assert.throws(() => loadConfig({ ...env, DB_PASSWORD: '' }), /DB_PASSWORD/);
    assert.throws(() => databaseConfig(env, true), /DB_MIGRATION_USER/);
    assert.equal(id(configuredId), configuredId);
    assert.throws(() => id(Number(configuredId)), { status: 400 });
    assert.throws(() => id([configuredId]), { status: 400 });
});

test('dashboard requires a properly generated signing secret and a trusted production origin', () => {
    assert.throws(() => loadConfig({ ...dashboard, SESSION_SECRET: undefined }), /SESSION_SECRET/);
    assert.throws(() => loadConfig({ ...dashboard, SESSION_SECRET: 'a'.repeat(43) }), /32 random bytes/);
    assert.throws(() => loadConfig({ ...dashboard, DASHBOARD_URL: 'http://bandb.example.test' }), /HTTPS/);
    assert.throws(() => loadConfig({ ...dashboard, TRUSTED_PROXIES: '0.0.0.0/0' }), /TRUSTED_PROXIES/);
    const config = loadConfig({ ...dashboard, TRUSTED_PROXIES: '127.0.0.1, 10.20.30.0/24' });
    assert.deepEqual(config.website.trustedProxies, ['127.0.0.1', '10.20.30.0/24']);
    assert.equal(config.website.production, true);
    assert.equal(config.website.idleMs, 1800000);
    assert.equal(config.website.absoluteMs, 28800000);
});

test('remote MySQL connections require TLS with certificate and hostname verification', () => {
    assert.throws(() => loadConfig({ ...env, DB_HOST: 'mysql.example.test' }), /DB_TLS=true/);
    const config = loadConfig({ ...env, DB_HOST: 'mysql.example.test', DB_TLS: 'true' });
    assert.equal(config.database.ssl.rejectUnauthorized, true);
    assert.equal(config.database.ssl.verifyIdentity, true);
    assert.equal(config.database.ssl.minVersion, 'TLSv1.2');
});

test('evidence only accepts HTTP(S) links and server logging omits driver details', t => {
    assert.equal(evidenceURL('https://example.test/a.png?q=yes'), 'https://example.test/a.png?q=yes');
    assert.equal(evidenceURL('ftp://example.test/a.png'), null);
    assert.equal(evidenceURL('https://user:password@example.test/file'), null);
    const output = t.mock.method(console, 'error', () => {});
    const error = Object.assign(new Error('driver message with private parameters'), { code: 'ER_TEST', sql: 'private SQL' });
    log('database_failed', error);
    assert.equal(output.mock.calls.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(output.mock.calls[0].arguments[0])).sort(), ['errorCode', 'event', 'time']);
});
