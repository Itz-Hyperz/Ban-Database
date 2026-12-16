const { Store } = require('express-session');

class ProgramSessionStore extends Store {
    constructor(db) {
        super();
        this.db = db;
    }

    get(id, done) {
        this.db.query('SELECT data FROM ptd_web_sessions WHERE sid = ? AND expires_at > ?', [id, Date.now()])
            .then(([row]) => row ? JSON.parse(row.data) : null).then(value => done(null, value), done);
    }

    set(id, value, done) {
        const expiry = new Date(value.cookie.expires).getTime();
        this.db.query('INSERT INTO ptd_web_sessions (sid, data, expires_at) VALUES (?, ?, ?) ' +
            'ON DUPLICATE KEY UPDATE data = VALUES(data), expires_at = VALUES(expires_at)',
        [id, JSON.stringify(value), expiry]).then(() => done?.(), done);
    }

    destroy(id, done) {
        this.db.query('DELETE FROM ptd_web_sessions WHERE sid = ?', [id]).then(() => done?.(), done);
    }

    touch(id, value, done) {
        this.db.query('UPDATE ptd_web_sessions SET expires_at = ? WHERE sid = ?', [new Date(value.cookie.expires).getTime(), id])
            .then(() => done?.(), done);
    }
}

module.exports = ProgramSessionStore;
