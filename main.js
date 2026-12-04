const { init } = require('./src/Client');
const { loadConfig } = require('./config');
const { log } = require('./src/security');

async function start() {
    let config;
    try {
        config = loadConfig();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
        return;
    }
    try {
        await init(config);
    } catch (error) {
        log('startup_failed', error, { detail: 'Check database connectivity and migrations, Discord token and listener settings.' });
        process.exitCode = 1;
    }
}

start();
