const mysql = require('mysql2/promise');
const { randomBytes } = require('node:crypto');
const { migrate } = require('../src/db/migrate');
const { createDatabase } = require('../src/db');

const enabled = Boolean(process.env.BANDB_TEST_ADMIN_SOCKET || process.env.BANDB_TEST_ADMIN_PORT);
const account = name => mysql.escape(name) + '@' + mysql.escape(process.env.BANDB_TEST_ADMIN_SOCKET ? 'localhost' : '%');

async function database(t) {
    const socketPath = process.env.BANDB_TEST_ADMIN_SOCKET;
    const port = Number(process.env.BANDB_TEST_ADMIN_PORT);
    const settings = socketPath ? { socketPath } : { host: '127.0.0.1', port };
    const admin = await mysql.createConnection({ ...settings, user: 'root', password: process.env.BANDB_TEST_ADMIN_PASSWORD });
    const suffix = randomBytes(7).toString('hex');
    const name = 'bandb_test_' + suffix;
    const owner = 'bdm_' + suffix;
    const runtime = 'bda_' + suffix;
    const password = randomBytes(24).toString('hex');
    const escapedName = mysql.escapeId(name);
    const dbSettings = { ...settings, database: name, timezone: 'Z', dateStrings: true, charset: 'utf8mb4' };
    const db = createDatabase({ ...dbSettings, user: runtime, password });
    t.after(async () => {
        await db.close();
        await admin.query('DROP DATABASE IF EXISTS ' + escapedName);
        await admin.query(`DROP USER IF EXISTS ${account(owner)}, ${account(runtime)}`);
        await admin.end();
    });
    await admin.query('CREATE DATABASE ' + escapedName + ' CHARACTER SET utf8mb4');
    for (const user of [owner, runtime]) await admin.query(`CREATE USER ${account(user)} IDENTIFIED BY ?`, [password]);
    await admin.query(`GRANT ALL ON ${escapedName}.* TO ${account(owner)}`);
    const prepare = async () => {
        await migrate({ ...dbSettings, user: owner, password });
        const grants = {
            schema_migrations: 'SELECT',
            moderation_audit: 'INSERT',
            moderation_subjects: 'INSERT, UPDATE, SELECT',
            bannedusers: 'SELECT, INSERT, UPDATE',
            reports: 'SELECT, INSERT, UPDATE',
            appeals: 'SELECT, INSERT, UPDATE',
            staff: 'SELECT, INSERT, DELETE',
            guilds: 'SELECT, INSERT, UPDATE, DELETE',
            ban_enforcement: 'SELECT, INSERT, UPDATE, DELETE',
            dashboard_sessions: 'SELECT, INSERT, UPDATE, DELETE',
            oauth_states: 'SELECT, INSERT, UPDATE, DELETE',
            rate_limits: 'SELECT, INSERT, UPDATE, DELETE',
            discord_drafts: 'SELECT, INSERT, DELETE',
        };
        for (const [table, privileges] of Object.entries(grants)) {
            await admin.query(`GRANT ${privileges} ON ${escapedName}.${mysql.escapeId(table)} TO ${account(runtime)}`);
        }
    };
    const seed = (sql, params) => admin.execute(sql.replaceAll('TEST_SCHEMA', escapedName), params);
    return { db, prepare, seed };
}

module.exports = { enabled, database };
