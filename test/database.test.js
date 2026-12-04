const assert = require('node:assert/strict');
const test = require('node:test');
const { database, enabled } = require('./database');
const { changeStaff, changeBan, submit, decide, isBanned, activeBan } = require('../src/moderation');

const staff = '100000000000000001';
const owner = '100000000000000002';
const user = '100000000000000003';
const reporter = '100000000000000004';
const config = { botOwners: [owner] };
const reason = `It's a "quoted" reason with an apostrophe and 日本語.`;
const proof = 'https://example.test/evidence.jpg';
const banDetails = { reason, proof };

test('migration preserves legacy records, reports duplicate conflicts, and restricts runtime privileges', { skip: !enabled }, async t => {
    const { db, prepare, seed } = await database(t);
    await seed(`CREATE TABLE TEST_SCHEMA.bannedusers (banid INT NOT NULL AUTO_INCREMENT PRIMARY KEY, active BOOLEAN,
        userid VARCHAR(255), reason TEXT, proof TEXT, bannedby VARCHAR(255), bannedat VARCHAR(255))`);
    await seed('CREATE TABLE TEST_SCHEMA.staff (userid VARCHAR(255))');
    await seed('INSERT INTO TEST_SCHEMA.staff (userid) VALUES (?), (?)', [staff, staff]);
    await seed(`INSERT INTO TEST_SCHEMA.bannedusers (active, userid, reason, proof, bannedby, bannedat)
        VALUES (1, ?, ?, ?, ?, '02-29-2024 14:30'), (0, ?, ?, ?, ?, 'legacy custom date')`, [
        user, reason, proof, staff, user, reason, proof, staff,
    ]);
    await assert.rejects(prepare(), /duplicate staff IDs/);
    let [rows] = await seed('SELECT COUNT(*) AS count FROM TEST_SCHEMA.staff');
    assert.equal(rows[0].count, 2);
    await seed('DELETE FROM TEST_SCHEMA.staff WHERE userid = ? LIMIT 1', [staff]);
    await prepare();
    await prepare();
    rows = await db.run('SELECT reason, bannedat, banned_at FROM bannedusers ORDER BY banid');
    assert.equal(rows[0].reason, reason);
    assert.equal(rows[0].bannedat, '02-29-2024 14:30');
    assert.equal(rows[0].banned_at, '2024-02-29 14:30:00.000');
    assert.equal(rows[1].bannedat, 'legacy custom date');
    assert.equal(rows[1].banned_at, null);
    assert.equal((await db.run('SELECT * FROM ban_enforcement')).length, 0);
    await assert.rejects(db.run('CREATE TABLE forbidden (id INT)'), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
    await assert.rejects(db.run('INSERT INTO staff (userid) VALUES (?)', [staff]), { code: 'ER_DUP_ENTRY' });
    await assert.rejects(db.run('INSERT INTO reports (userid, reportedby, status, reason) VALUES (?, ?, ?, ?)',
        [user, reporter, 9, reason]), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
});

test('concurrent moderation preserves quotes, uniqueness and idempotent decisions', { skip: !enabled }, async t => {
    const { db, prepare, seed } = await database(t);
    await prepare();
    await assert.rejects(changeStaff(db, config, reporter, staff, true), { status: 403 });
    const grants = await Promise.all([changeStaff(db, config, owner, staff, true), changeStaff(db, config, owner, staff, true)]);
    assert.deepEqual(grants.sort(), [false, true]);
    await assert.rejects(submit(db, 'appeal', user, { reason }), { status: 403 });

    const bans = await Promise.allSettled(Array.from({ length: 6 }, () => changeBan(db, staff, user, true, banDetails)));
    assert.equal(bans.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(bans.filter(result => result.status === 'rejected').every(result => result.reason.status === 409));
    assert.equal((await activeBan(db, user)).reason, reason);
    const appeals = await Promise.allSettled(Array.from({ length: 4 }, () => submit(db, 'appeal', user, { reason })));
    const active = appeals.filter(result => result.status === 'fulfilled');
    assert.equal(active.length, 1);
    assert.ok(appeals.filter(result => result.status === 'rejected').every(result => result.reason.status === 409));
    const rid = active[0].value.recordId;
    await assert.rejects(decide(db, 'appeal', rid, reporter, true), { status: 403 });
    assert.equal(await isBanned(db, user), true);
    const decisions = await Promise.allSettled([decide(db, 'appeal', rid, staff, true), decide(db, 'appeal', rid, staff, true)]);
    assert.equal(decisions.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(decisions.find(result => result.status === 'rejected').reason.status, 409);
    assert.equal(await isBanned(db, user), false);

    const report = await submit(db, 'report', reporter, { userId: user, reason, proof });
    await assert.rejects(decide(db, 'report', report.recordId, staff, true, { reason, proof: 'not a URL' }), { status: 400 });
    assert.equal((await db.one('SELECT status FROM reports WHERE reportid = ?', [report.recordId])).status, 0);
    const results = await Promise.allSettled(Array.from({ length: 3 }, () => decide(db, 'report', report.recordId, staff, true, banDetails)));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await isBanned(db, user), true);
    await assert.rejects(changeBan(db, staff, user, false, { expectedBanId: (await decisions.find(r => r.status === 'fulfilled').value).changedBan.banid }), { status: 409 });
    const pending = await submit(db, 'appeal', user, { reason });
    await decide(db, 'appeal', pending.recordId, staff, false, { reason: 'Decision with "quotes".' });
    assert.equal((await db.one('SELECT reason, decision_reason FROM appeals WHERE appealid = ?', [pending.recordId])).reason, reason);
    const denied = await submit(db, 'report', reporter, { userId: user, reason, proof });
    await decide(db, 'report', denied.recordId, staff, false, { reason });
    assert.equal((await db.one('SELECT decision_reason FROM reports WHERE reportid = ?', [denied.recordId])).decision_reason, reason);
    assert.equal(await changeStaff(db, config, owner, staff, false), true);
    await assert.rejects(changeBan(db, staff, user, false), { status: 403 });
    const [audit] = await seed('SELECT event, COUNT(*) AS count FROM TEST_SCHEMA.moderation_audit GROUP BY event');
    assert.equal(audit.find(row => row.event === 'global_ban').count, 2);
    assert.equal(audit.find(row => row.event === 'global_unban').count, 1);
});

test('a pending appeal does not follow its user to a later global ban', { skip: !enabled }, async t => {
    const { db, prepare } = await database(t);
    await prepare();
    await changeStaff(db, config, owner, staff, true);
    await changeBan(db, staff, user, true, banDetails);
    const appeal = await submit(db, 'appeal', user, { reason });
    await changeBan(db, staff, user, false);
    await changeBan(db, staff, user, true, banDetails);
    await assert.rejects(decide(db, 'appeal', appeal.recordId, staff, true), { status: 409 });
    assert.equal(await isBanned(db, user), true);
});
