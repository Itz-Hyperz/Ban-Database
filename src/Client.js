const { Client, Events, GatewayIntentBits } = require('discord.js');
const { loadConfig } = require('../config');
const { createDatabase } = require('./db');
const { schemaVersion } = require('./db/migrations');
const { log } = require('./security');

async function init(config = loadConfig()) {
    const db = createDatabase(config.database);
    const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
        allowedMentions: { parse: [], repliedUser: false },
        rest: { timeout: 5000 },
    });
    client.config = config;
    let server;
    let cleanup;
    try {
        const row = await db.one('SELECT MAX(version) AS version FROM schema_migrations');
        if (row?.version !== schemaVersion) throw new Error('Apply the current database migrations before starting.');

        const handlers = new Map([
            [Events.ClientReady, require('./events/ready')],
            [Events.GuildCreate, require('./events/guildCreate')],
            [Events.GuildDelete, require('./events/guildDelete')],
            [Events.GuildMemberAdd, require('./events/guildMemberAdd')],
            [Events.InteractionCreate, require('./events/interactionCreate')],
        ]);
        for (const [event, handler] of handlers) {
            const dispatch = (...args) => handler(client, db, ...args).catch(error => log('discord_event_failed', error, { discordEvent: event }));
            if (event === Events.ClientReady) client.once(event, dispatch);
            else client.on(event, dispatch);
        }
        client.on(Events.Error, error => log('discord_client_error', error));
        if (config.debugmode) client.rest.on('rateLimited', () => log('discord_rate_limit'));

        if (config.website.enabled) {
            const app = require('./dashboard/routing').createApp(client, db);
            server = await new Promise((resolve, reject) => {
                const listener = app.listen(config.port, error => error ? reject(error) : resolve(listener));
                listener.requestTimeout = 15000;
                listener.headersTimeout = 10000;
            });
        }
        await client.login(config.token);
        cleanup = setInterval(async () => {
            try {
                const now = Date.now();
                await db.run('DELETE FROM discord_drafts WHERE expires_at <= ? LIMIT 10000', [now]);
                await db.run('DELETE FROM rate_limits WHERE expires_at <= ? LIMIT 10000', [now]);
                await db.run('DELETE FROM oauth_states WHERE expires_at <= ? LIMIT 10000', [now]);
                await db.run('DELETE FROM dashboard_sessions WHERE idle_expires <= ? OR absolute_expires <= ? LIMIT 10000', [now, now]);
            } catch (error) {
                log('expired_data_cleanup_failed', error);
            }
        }, 60000);
        cleanup.unref();
        let closing;
        const stop = () => {
            closing ??= (async () => {
                clearInterval(cleanup);
                if (server) await new Promise(resolve => server.close(resolve));
                await client.destroy();
                await db.close();
            })();
            return closing;
        };
        const onStop = () => stop().catch(error => {
            log('shutdown_failed', error);
            process.exitCode = 1;
        });
        process.once('SIGINT', onStop);
        process.once('SIGTERM', onStop);
        return { client, db, stop };
    } catch (error) {
        if (server) server.close();
        await client.destroy();
        await db.close();
        throw error;
    }
}

module.exports = { init };
