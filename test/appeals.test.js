const test = require('node:test');
const assert = require('node:assert/strict');
const discord = require('discord.js');
const express = require('express');
const passport = require('passport');
const dashboard = require('../src/dashboard/routing');
const { website } = require('../src/program/web');
const denyAppeal = require('../src/components/denyAppeal');
const submitDenial = require('../src/components/appealDenyModal');

const appellantId = '200000000000000001';
const avatar = 'https://example.com/bot.png';

test('web submission posts the appeal and redirects to a reloadable receipt', async t => {
    const config = {
        themeColor: '#ffffff', appealLogs: 'appeal-logs',
        website: { siteName: 'Ban Database', domain: 'https://example.com', oauthId: 'fixture', oauthToken: 'fixture', redirects: [] }
    };
    const appeals = [];
    const posted = [];
    let failInsert = false;
    const client = {
        config, discord, user: { avatarURL: () => avatar },
        users: { fetch: async id => ({ id, tag: 'appellant#0001' }) },
        channels: { cache: new Map([['appeal-logs', { send: async payload => posted.push(payload) }]]) }
    };
    const db = {
        query(sql, params, callback) {
            if (sql.startsWith('INSERT INTO appeals')) {
                if (failInsert) return callback(new Error('Fixture insert failure'));
                const appealid = appeals.length + 1;
                appeals.push({ appealid, userid: params[0], reason: params[1], status: 0 });
                return callback(null, { insertId: appealid });
            }
            assert.match(sql, /^SELECT \* FROM appeals/);
            return callback(null, appeals.filter(row => row.appealid === params[0] && row.userid === params[1]));
        }
    };

    const app = express();
    app.use(website(config, {
        orgs: { publicList: async () => ({ partners: [], affiliates: [] }) }, checks: {}, settings: {}
    }));
    await dashboard(client, db, app);
    app.use((error, req, res, next) => res.status(500).send(error.message));
    const strategy = passport._strategy('discord');
    t.mock.method(strategy._oauth2, 'getOAuthAccessToken', (code, params, done) => done(null, code, 'fixture-refresh', {}));
    t.mock.method(strategy, 'userProfile', (id, done) => done(null, { id }));
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = (path, options) => fetch(origin + path, { redirect: 'manual', ...options });
    const login = await request(`/auth/discord/callback?code=${appellantId}`);
    const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };

    const reason = 'I disagree with the "ban".';
    const submit = await request('/backend/create/appeal', { method: 'POST', headers, body: new URLSearchParams({ reason }) });
    assert.equal(submit.status, 303);
    const receipt = submit.headers.get('location');
    assert.equal(receipt, '/appeals/1?submitted=1');
    assert.equal(appeals[0].reason, reason);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].embeds[0].footer.text, 'Appeal ID: 1');
    assert.equal(posted[0].embeds[0].color, 0xffffff);
    assert.deepEqual(posted[0].components[0].components.map(button => button.customId), ['acceptAppeal', 'denyAppeal']);

    for (let visit = 0; visit < 2; visit++) {
        const page = await request(receipt, { headers });
        assert.equal(page.status, 200);
        assert.match(await page.text(), /Your appeal was submitted successfully/);
    }
    assert.equal(appeals.length, 1);
    assert.doesNotMatch(await (await request('/appeals/1', { headers })).text(), /Your appeal was submitted successfully/);

    failInsert = true;
    const failed = await request('/backend/create/appeal', { method: 'POST', headers, body: new URLSearchParams({ reason }) });
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.get('location'), null);
    assert.equal(posted.length, 1);

    const directory = await request('/partners');
    assert.match(directory.headers.get('content-security-policy'), /style-src 'self'/);
    assert.match(await directory.text(), /href="\/assets\/theme\.css"/);
    const stylesheet = await request('/assets/theme.css');
    assert.match(stylesheet.headers.get('content-type'), /^text\/css\b/);
    assert.match(await stylesheet.text(), /--accent: #ffffff; --accent-foreground: #000/);
});

test('denial saves the decision and DMs the appellant from the log message', async () => {
    const appeal = { userid: appellantId, status: 0 };
    let notice;
    let edit;
    let form;
    let deferred = false;
    const staffReplies = [];
    const client = {
        config: { themeColor: '#345678' }, discord, user: { avatarURL: () => avatar },
        users: { fetch: async id => {
            assert.equal(id, appellantId);
            assert.equal(appeal.status, 2);
            return { send: async payload => { notice = payload.embeds[0]; } };
        } }
    };
    const db = {
        query(sql, params, callback) {
            assert.equal(deferred, true);
            if (sql.startsWith('SELECT')) {
                assert.deepEqual(params, ['42']);
                return callback(null, appeal.status === 0 ? [appeal] : []);
            }
            assert.match(sql, /AND status = 0$/);
            assert.deepEqual(params, [" | Denied by staff - Reason:\nThe evidence doesn't support it.", '42']);
            appeal.status = 2;
            return callback(null, { affectedRows: 1 });
        }
    };
    const interaction = {
        message: { embeds: [{ footer: { text: 'Appeal ID: 42' } }] },
        user: { tag: 'staff#0001', username: 'staff' },
        fields: { getTextInputValue: id => {
            assert.equal(id, 'reason');
            return "The evidence doesn't support it.";
        } },
        showModal: async modal => { form = modal; },
        deferUpdate: async () => { deferred = true; },
        editReply: async payload => { edit = payload; },
        followUp: async payload => staffReplies.push(payload)
    };

    await denyAppeal(client, db, interaction);
    assert.equal(form.customId, 'appealDenyModal');
    await submitDenial(client, db, interaction);
    assert.equal(notice.color, 0x345678);
    assert.match(notice.description, /has denied your appeal[\s\S]*The evidence doesn't support it\./);
    assert.ok(edit.components[0].components.every(button => button.disabled));
    assert.deepEqual(staffReplies, []);

    notice = undefined;
    await submitDenial(client, db, interaction);
    assert.equal(notice, undefined);
    assert.match(staffReplies[0].content, /already resolved/);

    appeal.status = 0;
    client.users.fetch = async () => ({ send: async () => { throw new Error('DMs closed'); } });
    await submitDenial(client, db, interaction);
    assert.equal(appeal.status, 2);
    assert.match(staffReplies[1].content, /Discord could not deliver the DM/);
});
