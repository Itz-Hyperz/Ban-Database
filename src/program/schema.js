const tables = [
    'organizations', 'representatives', 'discord_roles', 'store_credentials', 'org_audit',
    'notifications', 'verifications', 'verification_audit', 'program_limits', 'web_sessions'
];
const draftTables = tables.map(name => 'ptd_' + name);
const schemaTag = 'affiliate-partner-program/001';
const reportTables = ['report_verification_cases', 'report_verification_audit'];
const reportSchemaTag = 'affiliate-partner-program/002';

async function inspectSchema(query) {
    const rows = await query('SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_COMMENT AS tag ' +
        'FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) IN (?)',
    [[...tables, ...draftTables, ...reportTables]]);
    const matches = new Map(rows.map(row => [row.name.toLowerCase(), row]));
    const current = tables.filter(name => matches.has(name));
    const draft = draftTables.filter(name => matches.has(name));
    const compatible = (name, tag) => {
        const row = matches.get(name);
        return row?.name === name && row.type === 'BASE TABLE' && row.engine === 'InnoDB' && row.tag === tag;
    };
    return {
        current, draft,
        report: reportTables.filter(name => matches.has(name)),
        conflicts: [...current.filter(name => !compatible(name, schemaTag)),
            ...reportTables.filter(name => matches.has(name) && !compatible(name, reportSchemaTag))],
        incompatibleDraft: draft.filter(name => !compatible(name, '') && !compatible(name, schemaTag))
    };
}

async function reportLinkState(query) {
    const rows = await query('SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, DATA_TYPE AS type FROM information_schema.COLUMNS ' +
        'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN (?)',
    ['verifications', ['appeal_id', 'report_id']]);
    const report = rows.find(row => row.name === 'report_id');
    const appeal = rows.find(row => row.name === 'appeal_id');
    if (!report && appeal?.nullable !== 'YES') return 'missing';
    if (report?.type !== 'int' || report.nullable !== 'YES' || appeal?.nullable !== 'YES') return 'conflict';
    const [key] = await query('SELECT 1 FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ' +
        'AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME = ? AND REFERENCED_COLUMN_NAME = ?',
    ['verifications', 'report_id', 'report_verification_cases', 'report_id']);
    return key ? 'ready' : 'conflict';
}

async function assertSchema(query) {
    const schema = await inspectSchema(query);
    if (schema.current.length !== tables.length || schema.report.length !== reportTables.length ||
        schema.draft.length || schema.conflicts.length || await reportLinkState(query) !== 'ready') {
        throw new Error('Run the affiliate and partner migration before enabling the program. The schema is incomplete or conflicts with existing tables.');
    }
}

module.exports = { tables, draftTables, schemaTag, reportTables, inspectSchema, reportLinkState, assertSchema };
