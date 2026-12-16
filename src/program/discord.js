function bounded(promise, timeout = 5000) {
    let timer;
    const deadline = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Discord request timed out.'), { code: 'PTD_TIMEOUT' })), timeout);
    });
    return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function discordAdapter(client) {
    function guildDetails(guildId) {
        const guild = client.guilds.cache.get(guildId);
        return { installed: Boolean(guild), name: guild?.name };
    }

    async function roleOptions(guildId) {
        const guild = client.guilds.cache.get(guildId);
        if (!guild?.available) return null;
        try {
            const roles = await bounded(guild.roles.fetch());
            return [...roles.values()].filter(role => role.id !== guildId)
                .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));
        } catch {
            return null;
        }
    }
    async function health(guildId, roleIds) {
        if (!guildId || !roleIds.length) return { ok: false, message: 'No customer roles are mapped for this product.' };
        try {
            const guild = client.guilds.cache.get(guildId);
            if (!guild?.available) {
                return { ok: false, message: 'Install PTD in the approved server or wait for Discord to restore access.' };
            }
            const roles = await bounded(guild.roles.fetch());
            if (roleIds.some(id => id === guildId || !roles.has(id))) {
                return { ok: false, message: 'Select existing customer roles from the approved server. The everyone role is ineligible.' };
            }
            await bounded(guild.members.fetch({ user: client.user.id, force: true, cache: false }));
            return { ok: true, guild, message: 'PTD can read the mapped roles and fetch a single server member.' };
        } catch {
            return { ok: false, message: 'PTD could not read roles or fetch a server member. Check the installation and Discord availability.' };
        }
    }

    async function verify(guildId, roleIds, userId) {
        const setup = await health(guildId, roleIds);
        if (!setup.ok) return 'unavailable';
        try {
            const member = await bounded(setup.guild.members.fetch({ user: userId, force: true, cache: false }));
            return roleIds.some(id => member.roles.cache.has(id)) ? 'verified' : 'not_confirmed';
        } catch (error) {
            return Number(error.code) === 10007 ? 'not_confirmed' : 'unavailable';
        }
    }

    async function notify(audience, destination, content) {
        const message = { ...(typeof content === 'string' ? { content } : content), allowedMentions: { parse: [], repliedUser: false } };
        if (audience === 'owner_channel') {
            const channel = await bounded(client.channels.fetch(destination, { force: true }));
            if (channel?.type !== 'GUILD_TEXT' || channel.permissionsFor(channel.guild.roles.everyone)?.has('VIEW_CHANNEL') !== false) {
                throw Object.assign(new Error('Alerts channel must be private.'), { code: 'PTD_PRIVATE_CHANNEL' });
            }
            await bounded(channel.send(message), 10000);
        } else {
            const user = await bounded(client.users.fetch(destination));
            await bounded(user.send(message), 10000);
        }
    }

    return { health, verify, notify, guildDetails, roleOptions };
}

module.exports = discordAdapter;
