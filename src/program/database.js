function database(pool) {
    const checked = new WeakSet();
    const queryWith = (connection) => (sql, params = []) => new Promise((resolve, reject) => {
        connection.query({ sql, timeout: 5000 }, params, (error, result) => {
            if (error) reject(error);
            else resolve(result);
        });
    });
    async function withConnection(callback) {
        const connection = await new Promise((resolve, reject) => {
            pool.getConnection((error, result) => error ? reject(error) : resolve(result));
        });
        const query = queryWith(connection);
        try {
            if (!checked.has(connection)) {
                // mysqljs escapes placeholders client-side with backslashes.
                const [session] = await query('SELECT @@SESSION.sql_mode AS mode');
                if (session.mode.split(',').includes('NO_BACKSLASH_ESCAPES')) {
                    throw new Error('The affiliate and partner program requires NO_BACKSLASH_ESCAPES to be disabled for its MySQL connections.');
                }
                checked.add(connection);
            }
            return await callback(query, connection);
        } finally {
            connection.release();
        }
    }
    return {
        query: (sql, params) => withConnection(query => query(sql, params)),
        transaction: callback => withConnection(async (query, connection) => {
            try {
                await query('START TRANSACTION');
                const result = await callback(query);
                await query('COMMIT');
                return result;
            } catch (error) {
                try {
                    await query('ROLLBACK');
                } catch {
                    connection.destroy();
                }
                throw error;
            }
        })
    };
}

module.exports = database;
