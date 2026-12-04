const session = require('express-session');
const { hash, matchesToken, RequestError } = require('../security');

class DatabaseSessionStore extends session.Store {
    constructor(db, options, now) {
        super();
        this.db = db;
        this.options = options;
        this.now = now;
    }

    get(sid, callback) {
        const now = this.now();
        this.db.one(`SELECT data FROM dashboard_sessions
            WHERE session_id = ? AND idle_expires > ? AND absolute_expires > ?`, [hash(sid), now, now])
            .then(row => callback(null, row?.data ?? null), callback);
    }

    set(sid, data, callback) {
        const now = this.now();
        const absolute = data.absoluteAt || now + this.options.absoluteMs;
        if (absolute <= now) return callback();
        this.db.run(`INSERT INTO dashboard_sessions (session_id, data, idle_expires, absolute_expires)
            VALUES (?, ?, ?, ?) AS incoming ON DUPLICATE KEY UPDATE
            data = IF(dashboard_sessions.idle_expires > ? AND dashboard_sessions.absolute_expires > ?
                AND JSON_TYPE(dashboard_sessions.data) <> 'NULL', incoming.data, dashboard_sessions.data),
            idle_expires = IF(dashboard_sessions.idle_expires > ? AND JSON_TYPE(dashboard_sessions.data) <> 'NULL',
                LEAST(incoming.idle_expires, dashboard_sessions.absolute_expires), dashboard_sessions.idle_expires)`,
        [hash(sid), JSON.stringify(data), Math.min(now + this.options.idleMs, absolute), absolute, now, now, now])
            .then(() => callback(), callback);
    }

    touch(sid, data, callback) {
        const now = this.now();
        this.db.run(`UPDATE dashboard_sessions SET idle_expires = LEAST(?, absolute_expires)
            WHERE session_id = ? AND idle_expires > ? AND absolute_expires > ? AND JSON_TYPE(data) <> 'NULL'`,
        [now + this.options.idleMs, hash(sid), now, now]).then(() => callback(), callback);
    }

    destroy(sid, callback) {
        // Keep a short-lived revocation marker so an in-flight request cannot recreate this session.
        const expires = this.now() + this.options.absoluteMs;
        this.db.run(`INSERT INTO dashboard_sessions (session_id, data, idle_expires, absolute_expires)
            VALUES (?, 'null', ?, ?) AS incoming ON DUPLICATE KEY UPDATE
            data = incoming.data, idle_expires = incoming.idle_expires, absolute_expires = incoming.absolute_expires`,
        [hash(sid), expires, expires]).then(() => callback(), callback);
    }
}

function cookieName(options) {
    return options.production ? '__Host-bandb.sid' : 'bandb.sid';
}

function sessionMiddleware(db, options, now) {
    return session({
        name: cookieName(options), secret: options.sessionSecret, store: new DatabaseSessionStore(db, options, now),
        resave: false, saveUninitialized: false, rolling: true,
        cookie: { maxAge: options.idleMs, httpOnly: true, secure: options.production, sameSite: 'lax', path: '/' },
    });
}

const sessionAction = (req, action) => new Promise((resolve, reject) => {
    req.session[action](error => error ? reject(error) : resolve());
});

function requireAuth(req, res, next) {
    if (!req.session?.user) {
        if (req.method === 'GET' && !req.path.startsWith('/api/')) return res.redirect('/auth/discord');
        throw new RequestError(401, 'Sign in to continue.');
    }
    res.locals.csrfToken = req.session.csrfToken;
    next();
}

function requireCsrf(origin) {
    return (req, res, next) => {
        if (!matchesToken(req.body?._csrf ?? req.get('X-CSRF-Token'), req.session.csrfToken) ||
            (req.get('Origin') && req.get('Origin') !== origin)) {
            throw new RequestError(403, 'The form could not be verified. Reload the page and try again.');
        }
        next();
    };
}

module.exports = { DatabaseSessionStore, cookieName, sessionMiddleware, sessionAction, requireAuth, requireCsrf };
