const { RequestError, id, text, evidence, log, isOwner } = require('./security');

const activeBan = (db, userId) => db.one(`SELECT banid, userid, reason, proof, bannedby, banned_at
    FROM bannedusers WHERE active_user = ?`, [id(userId)]);
const isBanned = async (db, userId) => Boolean(await db.one('SELECT 1 FROM bannedusers WHERE active_user = ?', [id(userId)]));
const isStaff = async (db, userId) => Boolean(await db.one('SELECT 1 FROM staff WHERE userid = ?', [id(userId)]));

async function requireStaff(tx, actor) {
    if (!await tx.one('SELECT userid FROM staff WHERE userid = ? FOR SHARE', [id(actor)])) {
        throw new RequestError(403, 'This operation requires database staff access.');
    }
}

async function lockSubject(tx, userId) {
    await tx.run('INSERT INTO moderation_subjects (userid) VALUES (?) ON DUPLICATE KEY UPDATE userid = userid', [id(userId)]);
}

async function audit(tx, event, actor, userId, recordId = null) {
    await tx.run(`INSERT INTO moderation_audit (event, actor, subject, record_id, created_at)
        VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))`, [event, id(actor), id(userId), recordId]);
}

async function changeStaff(db, config, actor, userId, add) {
    if (!isOwner(config, actor)) throw new RequestError(403, 'This operation requires bot owner access.');
    return db.transaction(async tx => {
        let result;
        try {
            result = await tx.run(add ? 'INSERT INTO staff (userid) VALUES (?)' : 'DELETE FROM staff WHERE userid = ?', [id(userId)]);
        } catch (error) {
            if (add && error.code === 'ER_DUP_ENTRY') return false;
            throw error;
        }
        if (!result.affectedRows) return false;
        await audit(tx, add ? 'staff_added' : 'staff_removed', actor, userId);
        return true;
    });
}

async function insertBan(tx, userId, reason, proof, actor) {
    if (userId === actor) throw new RequestError(400, 'You cannot ban yourself.');
    const result = await tx.run(`INSERT INTO bannedusers (active, userid, reason, proof, bannedby, banned_at)
        VALUES (1, ?, ?, ?, ?, UTC_TIMESTAMP(3))`, [userId, reason, proof, actor]);
    await audit(tx, 'global_ban', actor, userId, result.insertId);
    return { banid: result.insertId, userid: userId, reason, proof };
}

async function deactivateBan(tx, ban, actor) {
    await tx.run('UPDATE bannedusers SET active = 0 WHERE banid = ? AND active = 1', [ban.banid]);
    await audit(tx, 'global_unban', actor, ban.userid, ban.banid);
}

async function changeBan(db, actor, userId, add, details = {}) {
    id(userId);
    const reason = add ? text(details.reason) : null;
    const proof = add ? evidence(details.proof) : null;
    return db.transaction(async tx => {
        await requireStaff(tx, actor);
        await lockSubject(tx, userId);
        const ban = await activeBan(tx, userId);
        if (add && !ban) return insertBan(tx, userId, reason, proof, actor);
        if (!add && ban && (!details.expectedBanId || ban.banid === details.expectedBanId)) {
            await deactivateBan(tx, ban, actor);
            return ban;
        }
        throw new RequestError(409, add ? 'An active ban already exists.' : 'The active ban has changed or no longer exists.');
    });
}

function submission(kind, actor, fields) {
    return kind === 'report'
        ? { userId: id(fields.userId), reason: text(fields.reason), proof: evidence(fields.proof, true), actor: id(actor) }
        : { userId: id(actor), reason: text(fields.reason) };
}

async function insertSubmission(tx, kind, actor, fields) {
    const entry = submission(kind, actor, fields);
    if (kind === 'report') {
        const result = await tx.run(`INSERT INTO reports (userid, reason, proof, reportedby, status, created_at)
            VALUES (?, ?, ?, ?, 0, UTC_TIMESTAMP(3))`, [entry.userId, entry.reason, entry.proof, actor]);
        return { ...entry, recordId: result.insertId };
    }

    await lockSubject(tx, actor);
    const ban = await activeBan(tx, actor);
    if (!ban) throw new RequestError(403, 'You must have an active ban to appeal.');
    if (fields.banId !== undefined && fields.banId !== ban.banid) {
        throw new RequestError(409, 'The ban has changed. Start a new appeal for the current ban.');
    }
    try {
        const result = await tx.run(`INSERT INTO appeals (userid, reason, status, ban_id, created_at)
            VALUES (?, ?, 0, ?, UTC_TIMESTAMP(3))`, [actor, entry.reason, ban.banid]);
        return { ...entry, recordId: result.insertId };
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') throw new RequestError(409, 'You already have a pending appeal.');
        throw error;
    }
}

const submit = (db, kind, actor, fields) => db.transaction(tx => insertSubmission(tx, kind, actor, fields));

function reviewRecord(db, kind, recordId, lock = false) {
    // Both statements and the optional locking clause are application constants.
    const sql = kind === 'report'
        ? 'SELECT reportid AS recordId, userid, reason, proof, reportedby, status FROM reports WHERE reportid = ?'
        : 'SELECT appealid AS recordId, userid, reason, status, ban_id FROM appeals WHERE appealid = ?';
    return db.one(lock ? sql + ' FOR UPDATE' : sql, [recordId]);
}

async function decide(db, kind, recordId, actor, accept, details = {}) {
    return db.transaction(async tx => {
        await requireStaff(tx, actor);
        const row = await reviewRecord(tx, kind, recordId, true);
        if (!row || row.status !== 0) throw new RequestError(409, 'This submission is no longer pending.');
        let changedBan;
        if (accept) {
            await lockSubject(tx, row.userid);
            const ban = await activeBan(tx, row.userid);
            if (kind === 'report') {
                const reason = text(details.reason);
                const proof = evidence(details.proof);
                if (!ban) changedBan = await insertBan(tx, row.userid, reason, proof, actor);
            } else {
                if (!ban || (row.ban_id !== ban.banid && !(row.ban_id === null && details.expectedBanId === ban.banid))) {
                    throw new RequestError(409, 'The active ban could not be matched to this appeal.');
                }
                await deactivateBan(tx, ban, actor);
                changedBan = ban;
            }
        }
        const reason = accept ? null : text(details.reason);
        await tx.run(kind === 'report'
            ? 'UPDATE reports SET status = ?, decision_reason = ?, decided_at = UTC_TIMESTAMP(3) WHERE reportid = ? AND status = 0'
            : 'UPDATE appeals SET status = ?, decision_reason = ?, decided_at = UTC_TIMESTAMP(3) WHERE appealid = ? AND status = 0',
        [accept ? 1 : 2, reason, recordId]);
        await audit(tx, kind + (accept ? '_accepted' : '_denied'), actor, row.userid, recordId);
        return { row, changedBan };
    });
}

async function afterCommit(event, work, context) {
    try {
        return await work();
    } catch (error) {
        log(event, error, context);
        return null;
    }
}

module.exports = { activeBan, isBanned, isStaff, requireStaff, lockSubject, audit, changeStaff, changeBan,
    submission, insertSubmission, submit, reviewRecord, decide, afterCommit };
