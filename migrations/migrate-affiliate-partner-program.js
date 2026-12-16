const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { promisify } = require('node:util');
const mysql = require('mysql');
const { tables, draftTables, schemaTag, reportTables, inspectSchema, reportLinkState, assertSchema } = require('../src/program/schema');

async function readStatements(file) {
    const sql = await readFile(join(__dirname, file), 'utf8');
    return sql.trim().split(/;\s*(?=CREATE TABLE|ALTER TABLE|$)/i).filter(Boolean);
}

async function checkDraftColumns(query, statements) {
    const columns = await query('SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS ' +
        'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) ORDER BY TABLE_NAME, ORDINAL_POSITION', [draftTables]);
    for (const [index, name] of draftTables.entries()) {
        const definition = statements.find(statement => statement.includes('CREATE TABLE IF NOT EXISTS ' + tables[index] + ' ('));
        const expected = [...definition.matchAll(/^    ([a-z_]+) (?:INT|BIGINT|VARCHAR|CHAR|ENUM|BOOLEAN|BINARY|MEDIUMTEXT)\b/gm)]
            .map(match => match[1]);
        const actual = columns.filter(column => column.table_name === name).map(column => column.column_name);
        if (!expected.length || expected.join(',') !== actual.join(',')) {
            throw new Error('Draft table does not match the known migration: ' + name);
        }
    }
}

// The caller provides a dedicated connection so the advisory lock covers the whole migration.
async function migrate(query, { renameDraft = false } = {}) {
    const lock = "CONCAT('affiliate-partner:', LEFT(SHA2(DATABASE(), 256), 40))";
    const [selection] = await query('SELECT DATABASE() AS database_name, GET_LOCK(' + lock + ', 5) AS locked');
    if (!selection.database_name || selection.locked !== 1) {
        throw new Error('Select a database and wait for any other affiliate and partner migration to finish.');
    }
    try {
        const schema = await inspectSchema(query);
        if (schema.conflicts.length) {
            throw new Error('Migration refused to use conflicting tables: ' + schema.conflicts.join(', '));
        }
        const reportLink = await reportLinkState(query);
        if (reportLink === 'conflict' || (reportLink === 'ready' && schema.report.length !== reportTables.length)) {
            throw new Error('Migration refused to use an incompatible verification report link.');
        }
        const statements = await readStatements('001-affiliate-partner-program.sql');
        if (schema.draft.length) {
            if (!renameDraft || schema.current.length || schema.draft.length !== tables.length || schema.incompatibleDraft.length) {
                throw new Error('Draft tables detected. Use --rename-draft-tables with the complete early-draft schema and no destination tables.');
            }
            await checkDraftColumns(query, statements);
            // Tag first so an interruption before the atomic rename can be retried safely.
            for (const name of draftTables) {
                await query('ALTER TABLE ?? COMMENT = ?', [name, schemaTag]);
            }
            await query('RENAME TABLE ' + tables.map(() => '?? TO ??').join(', '),
                tables.flatMap((name, index) => [draftTables[index], name]));
        } else if (schema.current.length !== tables.length) {
            for (const statement of statements) {
                await query(statement);
            }
        }
        if (reportLink === 'missing') {
            for (const statement of await readStatements('002-report-verification.sql')) {
                await query(statement);
            }
        }
        await assertSchema(query);
    } finally {
        await query('SELECT RELEASE_LOCK(' + lock + ')');
    }
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--rename-draft-tables')) {
        throw new Error('Usage: node migrations/migrate-affiliate-partner-program.js [--rename-draft-tables]');
    }
    const config = require('../config').database;
    const connection = mysql.createConnection({
        ...config,
        user: process.env.PTD_MIGRATION_DB_USER ?? config.user,
        password: process.env.PTD_MIGRATION_DB_PASSWORD ?? config.password,
        multipleStatements: false
    });
    const query = promisify(connection.query).bind(connection);
    try {
        await migrate(query, { renameDraft: args.length === 1 });
        console.log('Affiliate and partner migration is complete.');
    } finally {
        await promisify(connection.end).call(connection);
    }
}

if (require.main === module) main().catch(error => {
    console.error(error.code ? 'Affiliate and partner migration failed (' + error.code + ').' : error.message);
    process.exitCode = 1;
});

module.exports = migrate;
