// The initial schema also adopts unversioned installations with the original tables.
const baseline = [
    `CREATE TABLE IF NOT EXISTS guilds (guildid VARCHAR(255), autobans BOOLEAN, autounbans BOOLEAN, logging VARCHAR(255))`,
    `CREATE TABLE IF NOT EXISTS bannedusers (banid INT NOT NULL AUTO_INCREMENT PRIMARY KEY, active BOOLEAN,
        userid VARCHAR(255), reason TEXT, proof TEXT, bannedby VARCHAR(255), bannedat VARCHAR(255))`,
    `CREATE TABLE IF NOT EXISTS reports (reportid INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        userid VARCHAR(255), reason TEXT, proof TEXT, reportedby VARCHAR(255), status INT)`,
    `CREATE TABLE IF NOT EXISTS appeals (appealid INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        userid VARCHAR(255), reason TEXT, status INT)`,
    `CREATE TABLE IF NOT EXISTS staff (userid VARCHAR(255))`,
];

const conflicts = [
    ['duplicate guild IDs', 'SELECT guildid FROM guilds GROUP BY guildid HAVING COUNT(*) > 1 LIMIT 1'],
    ['duplicate staff IDs', 'SELECT userid FROM staff GROUP BY userid HAVING COUNT(*) > 1 LIMIT 1'],
    ['duplicate active bans', 'SELECT userid FROM bannedusers WHERE active = 1 GROUP BY userid HAVING COUNT(*) > 1 LIMIT 1'],
    ['duplicate pending appeals', 'SELECT userid FROM appeals WHERE status = 0 GROUP BY userid HAVING COUNT(*) > 1 LIMIT 1'],
    ['invalid guild settings', `SELECT 1 FROM guilds WHERE guildid IS NULL OR guildid NOT REGEXP '^[0-9]{17,20}$'
        OR autobans IS NULL OR autobans NOT IN (0, 1) OR autounbans IS NULL OR autounbans NOT IN (0, 1) LIMIT 1`],
    ['invalid staff IDs', "SELECT 1 FROM staff WHERE userid IS NULL OR userid NOT REGEXP '^[0-9]{17,20}$' LIMIT 1"],
    ['invalid ban records', `SELECT 1 FROM bannedusers WHERE userid IS NULL OR userid NOT REGEXP '^[0-9]{17,20}$'
        OR bannedby IS NULL OR bannedby NOT REGEXP '^[0-9]{17,20}$' OR active IS NULL OR active NOT IN (0, 1)
        OR reason IS NULL LIMIT 1`],
    ['invalid reports', `SELECT 1 FROM reports WHERE userid IS NULL OR userid NOT REGEXP '^[0-9]{17,20}$'
        OR reportedby IS NULL OR reportedby NOT REGEXP '^[0-9]{17,20}$' OR status IS NULL OR status NOT IN (0, 1, 2)
        OR reason IS NULL LIMIT 1`],
    ['invalid appeals', `SELECT 1 FROM appeals WHERE userid IS NULL OR userid NOT REGEXP '^[0-9]{17,20}$'
        OR status IS NULL OR status NOT IN (0, 1, 2) OR reason IS NULL LIMIT 1`],
];

const harden = [
    ['guilds', 'PRIMARY', `ALTER TABLE guilds ENGINE=InnoDB, CONVERT TO CHARACTER SET utf8mb4,
        MODIFY guildid VARCHAR(20) NOT NULL, MODIFY autobans BOOLEAN NOT NULL DEFAULT FALSE,
        MODIFY autounbans BOOLEAN NOT NULL DEFAULT FALSE, MODIFY logging VARCHAR(20) NOT NULL DEFAULT 'none',
        ADD PRIMARY KEY (guildid), ADD CHECK (autobans IN (0,1)), ADD CHECK (autounbans IN (0,1))`],
    ['staff', 'PRIMARY', `ALTER TABLE staff ENGINE=InnoDB, CONVERT TO CHARACTER SET utf8mb4,
        MODIFY userid VARCHAR(20) NOT NULL, ADD PRIMARY KEY (userid)`],
    ['bannedusers', 'uniq_active_ban', `ALTER TABLE bannedusers ENGINE=InnoDB, CONVERT TO CHARACTER SET utf8mb4,
        MODIFY userid VARCHAR(20) NOT NULL, MODIFY bannedby VARCHAR(20) NOT NULL, MODIFY reason TEXT NOT NULL,
        MODIFY active BOOLEAN NOT NULL, ADD CHECK (active IN (0,1)),
        ADD COLUMN active_user VARCHAR(20) GENERATED ALWAYS AS (CASE WHEN active = 1 THEN userid END) STORED,
        ADD COLUMN banned_at DATETIME(3), ADD UNIQUE KEY uniq_active_ban (active_user),
        ADD INDEX ban_history (userid, banid), ADD INDEX ban_status (active, banid)`],
    ['reports', 'report_owner', `ALTER TABLE reports ENGINE=InnoDB, CONVERT TO CHARACTER SET utf8mb4,
        MODIFY userid VARCHAR(20) NOT NULL, MODIFY reportedby VARCHAR(20) NOT NULL, MODIFY reason TEXT NOT NULL,
        MODIFY status TINYINT NOT NULL, ADD CHECK (status IN (0,1,2)), ADD INDEX report_owner (reportedby, reportid),
        ADD COLUMN decision_reason TEXT, ADD COLUMN created_at DATETIME(3), ADD COLUMN decided_at DATETIME(3)`],
    ['appeals', 'uniq_pending_appeal', `ALTER TABLE appeals ENGINE=InnoDB, CONVERT TO CHARACTER SET utf8mb4,
        MODIFY userid VARCHAR(20) NOT NULL, MODIFY reason TEXT NOT NULL, MODIFY status TINYINT NOT NULL,
        ADD CHECK (status IN (0,1,2)), ADD COLUMN ban_id INT, ADD COLUMN decision_reason TEXT,
        ADD COLUMN created_at DATETIME(3), ADD COLUMN decided_at DATETIME(3),
        ADD COLUMN pending_user VARCHAR(20) GENERATED ALWAYS AS (CASE WHEN status = 0 THEN userid END) STORED,
        ADD UNIQUE KEY uniq_pending_appeal (pending_user), ADD INDEX appeal_owner (userid, appealid)`],
];

const operational = [
    `CREATE TABLE IF NOT EXISTS moderation_subjects (
        userid VARCHAR(20) PRIMARY KEY) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS moderation_audit (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, event VARCHAR(32) NOT NULL, actor VARCHAR(20) NOT NULL,
        subject VARCHAR(20) NOT NULL, record_id INT, created_at DATETIME(3) NOT NULL,
        INDEX audit_subject (subject, id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS ban_enforcement (
        guildid VARCHAR(20) NOT NULL, userid VARCHAR(20) NOT NULL, ban_id INT NOT NULL, marker CHAR(43) NOT NULL,
        enforced_at DATETIME(3) NOT NULL, PRIMARY KEY (guildid, userid), INDEX enforcement_ban (ban_id),
        FOREIGN KEY (ban_id) REFERENCES bannedusers (banid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS dashboard_sessions (
        session_id CHAR(64) PRIMARY KEY, data JSON NOT NULL, idle_expires BIGINT NOT NULL, absolute_expires BIGINT NOT NULL,
        INDEX session_idle (idle_expires), INDEX session_absolute (absolute_expires)) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS oauth_states (
        state_key CHAR(64) PRIMARY KEY, session_id CHAR(64) NOT NULL, verifier CHAR(43) NOT NULL,
        expires_at BIGINT NOT NULL, INDEX oauth_expiry (expires_at)) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key CHAR(64) PRIMARY KEY, hits INT UNSIGNED NOT NULL, expires_at BIGINT NOT NULL,
        INDEX rate_expiry (expires_at)) ENGINE=InnoDB`,
    `CREATE TABLE IF NOT EXISTS discord_drafts (
        token CHAR(43) PRIMARY KEY, actor VARCHAR(20) NOT NULL, kind VARCHAR(8) NOT NULL,
        data JSON NOT NULL, expires_at BIGINT NOT NULL, INDEX draft_expiry (expires_at)) ENGINE=InnoDB`,
];

const migrations = [
    [1, async db => {
        for (const sql of baseline) await db.run(sql + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    }],
    [2, async db => {
        const problems = [];
        for (const [label, sql] of conflicts) {
            if (await db.one(sql)) problems.push(label);
        }
        if (problems.length) throw new Error('Resolve these legacy data conflicts before migrating: ' + problems.join(', '));
        await db.run(`UPDATE guilds SET logging = 'none' WHERE logging IS NULL OR logging NOT REGEXP '^[0-9]{17,20}$'`);
        for (const [table, index, sql] of harden) {
            if (!await db.one(`SELECT 1 FROM information_schema.statistics
                WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`, [table, index])) {
                await db.run(sql);
            }
        }
        // Preserve the original string even when it used a custom date format.
        const rows = await db.run('SELECT banid, bannedat FROM bannedusers WHERE banned_at IS NULL AND bannedat IS NOT NULL');
        for (const row of rows) {
            const parts = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})$/.exec(row.bannedat);
            if (!parts || Number(parts[3]) < 1000) continue;
            const iso = `${parts[3]}-${parts[1]}-${parts[2]}T${parts[4]}:${parts[5]}:00.000Z`;
            const parsed = new Date(iso);
            if (Number.isFinite(+parsed) && parsed.toISOString() === iso) {
                await db.run('UPDATE bannedusers SET banned_at = ? WHERE banid = ?', [parsed, row.banid]);
            }
        }
    }],
    [3, async db => {
        for (const sql of operational) await db.run(sql);
    }],
];

module.exports = { migrations, schemaVersion: migrations.at(-1)[0] };
