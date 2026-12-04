const { createHash } = require('node:crypto');
const { RequestError, randomToken, hash, isId } = require('../security');
const { sessionAction, cookieName } = require('./session');

const api = 'https://discord.com/api/v10';
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const scope = 'identify guilds';

async function discordJSON(fetch, endpoint, options) {
    const response = await fetch(api + endpoint, { ...options, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Discord OAuth request failed.');
    return response.json();
}

function oauth(db, options, fetch, now) {
    const redirect = options.domain + '/auth/discord/callback';
    const sessionHash = req => hash(req.sessionID);
    return {
        async start(req, res) {
            const state = randomToken();
            const verifier = randomToken();
            const challenge = createHash('sha256').update(verifier).digest('base64url');
            req.session.absoluteAt ??= now() + options.absoluteMs;
            await sessionAction(req, 'save');
            await db.run('INSERT INTO oauth_states (state_key, session_id, verifier, expires_at) VALUES (?, ?, ?, ?)',
                [hash(state), sessionHash(req), verifier, now() + 5 * 60000]);
            const params = new URLSearchParams({ client_id: options.oauthId, response_type: 'code',
                redirect_uri: redirect, scope, state, code_challenge: challenge, code_challenge_method: 'S256' });
            res.redirect('https://discord.com/oauth2/authorize?' + params);
        },

        async callback(req, res) {
            const { state, code } = req.query;
            if (typeof state !== 'string' || !tokenFormat.test(state) || !req.session.absoluteAt) {
                throw new RequestError(400, 'Invalid or expired Discord sign-in.');
            }

            const verifier = await db.transaction(async tx => {
                const key = hash(state);
                const row = await tx.one(`SELECT verifier FROM oauth_states
                    WHERE state_key = ? AND session_id = ? AND expires_at > ? FOR UPDATE`, [key, sessionHash(req), now()]);
                if (!row) return null;
                await tx.run('DELETE FROM oauth_states WHERE state_key = ?', [key]);
                return row.verifier;
            });
            if (!verifier || typeof code !== 'string' || !code || code.length > 2048) {
                throw new RequestError(400, 'Invalid or expired Discord sign-in.');
            }

            const tokens = await discordJSON(fetch, '/oauth2/token', {
                method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ grant_type: 'authorization_code', client_id: options.oauthId,
                    client_secret: options.oauthToken, code, code_verifier: verifier, redirect_uri: redirect }),
            });
            if (typeof tokens.access_token !== 'string') throw new Error('Discord sign-in did not return an access token.');
            const authorization = { headers: { Authorization: 'Bearer ' + tokens.access_token } };
            const [user, guilds] = await Promise.all([
                discordJSON(fetch, '/users/@me', authorization),
                discordJSON(fetch, '/users/@me/guilds?limit=200', authorization),
            ]);
            if (!isId(user.id) || !Array.isArray(guilds)) throw new Error('Discord sign-in profile was invalid.');
            // OAuth guilds are display hints only. Management routes fetch the current owner directly.
            const displayGuilds = guilds.filter(guild => guild.owner === true && isId(guild.id) && typeof guild.name === 'string')
                .map(guild => ({ id: guild.id, name: guild.name.slice(0, 100),
                    icon: typeof guild.icon === 'string' && /^(?:a_)?[a-f0-9]{32}$/.test(guild.icon) ? guild.icon : null }));

            await sessionAction(req, 'regenerate');
            req.session.absoluteAt = now() + options.absoluteMs;
            req.session.user = { id: user.id, guilds: displayGuilds };
            req.session.csrfToken = randomToken();
            await sessionAction(req, 'save');
            res.redirect('/account');
        },

        async logout(req, res) {
            const sid = sessionHash(req);
            await sessionAction(req, 'destroy');
            await db.run('DELETE FROM oauth_states WHERE session_id = ?', [sid]);
            res.clearCookie(cookieName(options), { httpOnly: true, secure: options.production, sameSite: 'lax', path: '/' });
            res.redirect(303, '/');
        },
    };
}

module.exports = { oauth };
