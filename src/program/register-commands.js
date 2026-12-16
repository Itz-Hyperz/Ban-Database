const { ApplicationCommandManager } = require('discord.js');
const { organizationCommand, customerCommand } = require('./commands');
const { isDiscordId } = require('./validation');

function errorDetails(error) {
    const status = error?.httpStatus ?? error?.status;
    const code = String(error?.code ?? '');
    return [
        Number.isInteger(status) && 'HTTP ' + status,
        /^[A-Z0-9_]{1,50}$/.test(code) && 'code ' + code
    ].filter(Boolean).join(', ') || 'Check the bot token and Discord connectivity.';
}

async function registerCommands(client, logger = console) {
    // Discord's HTTP API accepts command upserts before the gateway is ready.
    const applicationId = client.application?.id ?? (await client.api.applications('@me').get())?.id;
    if (!isDiscordId(applicationId)) throw Object.assign(new Error('Missing Discord application ID.'), { code: 'APPLICATION_ID_MISSING' });

    const commands = [organizationCommand, customerCommand];
    const endpoint = client.api.applications(applicationId).commands;
    const registered = [];
    for (const { info } of commands) {
        try {
            await endpoint.post({ data: ApplicationCommandManager.transformCommand(info) });
            registered.push('/' + info.name);
        } catch (error) {
            logger.error('[PTD Program] Could not register /' + info.name + '. ' + errorDetails(error));
        }
    }
    logger.info('[PTD Program] Registered ' + registered.length + '/' + commands.length + ' global Discord commands.');
    if (registered.length === commands.length) {
        try {
            const existing = await endpoint.get();
            for (const command of existing) {
                if (command.type === 1 && ['affiliate', 'partner'].includes(command.name) && isDiscordId(command.id) &&
                    command.description === 'Manage approved PTD ' + command.name + ' organizations') {
                    await client.api.applications(applicationId).commands(command.id).delete();
                }
            }
        } catch (error) {
            logger.error('[PTD Program] Could not retire legacy program commands. ' + errorDetails(error));
        }
    }
    return registered;
}

module.exports = { registerCommands, errorDetails };
