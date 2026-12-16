function database(pool) {
    const queryWith = (connection) => (sql, params = []) => new Promise((resolve, reject) => {
        connection.query({ sql, timeout: 5000 }, params, (error, result) => {
            if (error) reject(error);
            else resolve(result);
        });
    });
    return {
        query: queryWith(pool),
        async transaction(callback) {
            const connection = await new Promise((resolve, reject) => {
                pool.getConnection((error, result) => error ? reject(error) : resolve(result));
            });
            const query = queryWith(connection);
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
            } finally {
                connection.release();
            }
        }
    };
}

module.exports = database;
