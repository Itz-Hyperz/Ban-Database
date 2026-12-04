const mysql = require('mysql2/promise');
const { databaseConfig } = require('../../config');
const { migrations } = require('./migrations');

async function migrate(settings) {
    const connection = await mysql.createConnection(settings);
    const db = {
        async run(sql, params = []) { return (await connection.execute(sql, params))[0]; },
        async one(sql, params) { return (await this.run(sql, params))[0]; },
    };
    try {
        const lock = await db.one("SELECT GET_LOCK(CONCAT('bandb:migrate:', LEFT(SHA2(DATABASE(), 256), 40)), 5) AS acquired");
        if (lock.acquired !== 1) throw new Error('Another schema migration is running.');
        await db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
            version INT PRIMARY KEY, applied_at DATETIME(3) NOT NULL) ENGINE=InnoDB`);
        for (const [version, apply] of migrations) {
            if (await db.one('SELECT version FROM schema_migrations WHERE version = ?', [version])) continue;
            await apply(db);
            await db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, UTC_TIMESTAMP(3))', [version]);
        }
    } finally {
        await connection.end();
    }
}

if (require.main === module) {
    (async () => {
        await migrate(databaseConfig(process.env, true));
        console.log('Database schema is current.');
    })().catch(error => {
        console.error(error.code ? `Database migration failed (${error.code}). Check the schema and migration grants.` : error.message);
        process.exitCode = 1;
    });
}

module.exports = { migrate };
