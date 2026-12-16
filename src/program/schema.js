const tables = [
    'organizations', 'representatives', 'discord_roles', 'store_credentials', 'org_audit',
    'notifications', 'verifications', 'verification_audit', 'program_limits', 'web_sessions'
];
const draftTables = tables.map(name => 'ptd_' + name);
const schemaTag = 'affiliate-partner-program/001';

async function inspectSchema(query) {
    const rows = await query('SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_COMMENT AS tag ' +
        'FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) IN (?)',
    [[...tables, ...draftTables]]);
    const matches = new Map(rows.map(row => [row.name.toLowerCase(), row]));
    const current = tables.filter(name => matches.has(name));
    const draft = draftTables.filter(name => matches.has(name));
    const compatible = (name, tag) => {
        const row = matches.get(name);
        return row?.name === name && row.type === 'BASE TABLE' && row.engine === 'InnoDB' && row.tag === tag;
    };
    return {
        current, draft,
        conflicts: current.filter(name => !compatible(name, schemaTag)),
        incompatibleDraft: draft.filter(name => !compatible(name, '') && !compatible(name, schemaTag))
    };
}

async function assertSchema(query) {
    const schema = await inspectSchema(query);
    if (schema.current.length !== tables.length || schema.draft.length || schema.conflicts.length) {
        throw new Error('Run the affiliate and partner migration before enabling the program. The schema is incomplete or conflicts with existing tables.');
    }
}

module.exports = { tables, draftTables, schemaTag, inspectSchema, assertSchema };
