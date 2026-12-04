const mysql = require('mysql2/promise');
const { RequestError, hash } = require('../security');

function access(executor) {
    return {
        async run(sql, params = []) {
            const [result] = await executor.execute(sql, params);
            return result;
        },
        async one(sql, params) {
            const rows = await this.run(sql, params);
            return rows[0];
        },
    };
}

function createDatabase(config) {
    const pool = mysql.createPool({ ...config, connectionLimit: 10, queueLimit: 100 });
    const db = access(pool);
    db.transaction = async work => {
        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();
            const result = await work(access(connection));
            await connection.commit();
            return result;
        } catch (error) {
            try {
                await connection.rollback();
            } catch {
                connection.destroy();
            }
            throw error;
        } finally {
            connection.release();
        }
    };
    db.close = () => pool.end();
    return db;
}

async function rateLimit(db, bucket, subject, limit, now = Date.now()) {
    const window = Math.floor(now / 60000);
    const key = hash(`${bucket}:${subject}:${window}`);
    return db.transaction(async tx => {
        await tx.run('INSERT INTO rate_limits (bucket_key, hits, expires_at) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE hits = hits + 1',
            [key, (window + 1) * 60000]);
        const row = await tx.one('SELECT hits FROM rate_limits WHERE bucket_key = ?', [key]);
        if (row.hits > limit) {
            const error = new RequestError(429, 'Too many requests. Try again shortly.');
            error.retryAfter = Math.ceil(((window + 1) * 60000 - now) / 1000);
            throw error;
        }
    });
}

module.exports = { createDatabase, rateLimit };
