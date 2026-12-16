const express = require('express');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { ProgramError, requireValue, isDiscordId, choice, tiers, statuses, sources } = require('./validation');
const { reportRef, sourceNames, explanations } = require('./report-verification');

const schema = (value, keys) => {
    requireValue(value && !Array.isArray(value) && Object.keys(value).length === keys.length &&
        keys.every(key => typeof value[key] === 'string'), 'Send only the documented JSON fields.');
};

function fail(error, res, asJson, config) {
    const expected = error instanceof ProgramError;
    const parseError = ['entity.parse.failed', 'entity.too.large', 'parameters.too.many'].includes(error.type);
    const status = expected ? error.status : parseError ? error.status : 503;
    const code = expected ? error.code : parseError ? 'invalid_input' : 'service_unavailable';
    const message = expected ? error.message : parseError ? 'Send a valid JSON object within the size limit.' :
        'The organization program is temporarily unavailable.';
    if (!expected && !parseError) console.error('[PTD Program] Web request failed.');
    if (status === 429) res.set('Retry-After', error.retryAfter || '3600');
    if (asJson) return res.status(status).json({ error: { code, message } });
    return res.status(status).render('program/message', { config, heading: 'Organization program', message });
}

function api(program) {
    const router = express.Router();
    const windows = new Map();
    let total = 0;
    let window = 0;
    router.use((req, res, next) => {
        res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        if (!req.secure) return next(new ProgramError(403, 'https_required', 'Use HTTPS.'));
        // Bound anonymous traffic before parsing the body or accessing SQL. Per-organization quotas are persistent.
        const minute = Math.floor(Date.now() / 60000);
        if (minute !== window) {
            windows.clear();
            total = 0;
            window = minute;
        }
        const limitError = () => Object.assign(new ProgramError(429, 'rate_limited', 'Try again in one minute.'), { retryAfter: '60' });
        if (++total > 3000) return next(limitError());
        const hits = (windows.get(req.ip) || 0) + 1;
        windows.set(req.ip, hits);
        if (hits > 120) return next(limitError());
        return next();
    });
    function credential(req) {
        const presented = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.get('Authorization') || '')?.[1];
        requireValue(presented, 'Supply a store credential as a Bearer token.', 401, 'invalid_credential');
        return presented;
    }
    router.get('/store/health', (req, res, next) => Promise.resolve().then(async () => {
        res.json(await program.checks.storeHealth(credential(req)));
    }).catch(next));
    router.post('/store/results', express.json({ limit: '2kb', inflate: false }), (req, res, next) => Promise.resolve().then(async () => {
        requireValue(req.is('application/json'), 'Use application/json.', 415, 'unsupported_media_type');
        const key = credential(req);
        schema(req.body, ['code', 'product', 'status']);
        res.json(await program.checks.submitStore(key, req.body));
    }).catch(next));
    router.use((req, res, next) => next(new ProgramError(404, 'not_found', 'API route not found.')));
    router.use((error, req, res, next) => {
        if (error.type === 'encoding.unsupported') error = new ProgramError(415, 'unsupported_media_type', 'Send uncompressed JSON.');
        if (error.status === 401) res.set('WWW-Authenticate', 'Bearer realm="PTD Store"');
        return fail(error, res, true);
    });
    return router;
}

function privateHeaders(req, res, next) {
    res.set({
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    });
    return next();
}

function website(app, client) {
    const { orgs, checks, settings } = client.program;
    const config = client.config;
    const router = express.Router();

    app.get('/partners', async (req, res) => {
        const imageSources = [...settings.logoOrigins].filter(origin => /^https:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin));
        res.set({
            'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' " + imageSources.join(' ') +
                "; base-uri 'none'; frame-ancestors 'none'"
        });
        try {
            const organizations = await orgs.publicList();
            // A logo origin can be retired without editing every public profile.
            for (const org of [...organizations.partners, ...organizations.affiliates]) {
                if (org.logo && !settings.logoOrigins.has(new URL(org.logo).origin)) org.logo = null;
            }
            return res.render('program/partners', { config, ...organizations, unavailable: false, inquiries: settings.inquiries });
        } catch {
            console.error('[PTD Program] Public directory failed.');
            return res.status(503).render('program/partners', { config, partners: [], affiliates: [], unavailable: true, inquiries: settings.inquiries });
        }
    });

    router.use(privateHeaders);
    router.get('/guide', (req, res) => res.render('program/guide', { config, support: settings.support }));
    router.use((req, res, next) => {
        if (!req.secure) return next(new ProgramError(403, 'https_required', 'Open this page over HTTPS.'));
        if (req.isAuthenticated() && isDiscordId(req.user?.id)) {
            res.locals.csrf = req.session.programCsrf ||= randomBytes(32).toString('hex');
            res.locals.config = config;
            return next();
        }
        if (req.method !== 'GET') return next(new ProgramError(401, 'login_required', 'Sign in with Discord and try again.'));
        req.session.loginRef = req.originalUrl;
        return res.redirect('/program/auth/discord');
    });
    router.use(express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 24, inflate: false }));
    router.use((req, res, next) => {
        if (req.method === 'GET' || req.method === 'HEAD') return next();
        const token = req.body?._csrf;
        if (req.get('Origin') !== settings.origin || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token) ||
            !timingSafeEqual(Buffer.from(token), Buffer.from(req.session.programCsrf))) {
            return next(new ProgramError(403, 'csrf_failed', 'Reload the form and try again.'));
        }
        return next();
    });

    const wrap = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res, req.user.id)).catch(next);
    const profile = (body, edit) => ({
        name: body.name, website: body.website, description: body.description,
        representatives: body.representatives, guild: body.guild, logo: body.logo,
        listed: body.listed === 'yes', confirm: edit && body.confirm === 'yes'
    });

    router.get('/admin', wrap(async (req, res, actor) => {
        const filters = { search: req.query.search, tier: req.query.tier, status: req.query.status,
            integration: req.query.integration, page: req.query.page };
        const directory = await orgs.list(actor, filters);
        const pageLink = (page) => {
            const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
            params.set('page', page);
            return '/program/admin?' + params;
        };
        res.render('program/admin', { directory, filters, tiers, statuses, pageLink });
    }));
    router.post('/admin', wrap(async (req, res, actor) => {
        const slug = await orgs.register(actor, { ...profile(req.body, false), slug: req.body.slug, tier: req.body.tier });
        res.redirect(303, '/program/admin/' + slug);
    }));
    router.get('/admin/:slug', wrap(async (req, res, actor) => {
        const organization = await orgs.inspect(actor, req.params.slug, true);
        res.render('program/organization', { organization, tiers });
    }));
    router.post('/admin/:slug', wrap(async (req, res, actor) => {
        const { slug } = req.params;
        const { action, reason, confirm } = req.body;
        const accepted = confirm === 'yes';
        switch (action) {
            case 'edit':
                await orgs.edit(actor, slug, profile(req.body, true));
                break;
            case 'status':
                await orgs.status(actor, slug, req.body.status, accepted, reason);
                break;
            case 'tier':
                await orgs.tier(actor, slug, req.body.tier, reason);
                break;
            case 'resend':
                await orgs.resend(actor, slug);
                break;
            default:
                throw new ProgramError(400, 'invalid_input', 'Choose a supported organization action.');
        }
        res.redirect(303, '/program/admin/' + slug);
    }));
    router.get('/integration/:slug', wrap(async (req, res, actor) => {
        const organization = await orgs.inspect(actor, req.params.slug);
        res.render('program/integration', { organization, documentation: settings.documentation });
    }));
    router.post('/integration/:slug', wrap(async (req, res, actor) => {
        const { slug } = req.params;
        if (req.body.action === 'attest') {
            const result = await checks.attest(actor, slug, req.body.code, req.body.product, req.body.status);
            return res.render('program/message', { heading: 'Verification submitted',
                message: 'The ' + result.status.replaceAll('_', ' ') + ' result was recorded.' });
        }
        if (['manual-on', 'manual-off'].includes(req.body.action)) {
            await orgs.manualPolicy(actor, slug, req.body.action === 'manual-on', req.body.confirm === 'yes');
            return res.redirect(303, '/program/integration/' + slug);
        }
        const credential = await orgs.credential(actor, slug, req.body.action, req.body.confirm === 'yes');
        if (!credential) return res.redirect(303, '/program/integration/' + slug);
        return res.render('program/secret', { heading: 'Store credential', secret: credential.token,
            details: 'Save this credential in your integration’s secret manager. PTD cannot show it again.',
            expiresAt: credential.expiresAt, back: '/program/integration/' + slug });
    }));
    router.get('/review', wrap(async (req, res, actor) => {
        requireValue(await orgs.staff(actor), 'Only PTD moderation staff can access review requests.', 403, 'forbidden');
        if (req.query.appeal === undefined) return res.render('program/review', { kind: 'appeal' });
        requireValue(typeof req.query.appeal === 'string' && /^[1-9][0-9]{0,9}$/.test(req.query.appeal), 'Enter a valid appeal ID.');
        return res.redirect('/program/review/' + req.query.appeal);
    }));
    router.get('/report-review', wrap(async (req, res, actor) => {
        requireValue(await orgs.staff(actor, undefined, false), 'Only PTD moderation staff can access report reviews.', 403, 'forbidden');
        if (req.query.report === undefined) return res.render('program/review', { kind: 'report' });
        requireValue(typeof req.query.report === 'string' && /^[1-9][0-9]{0,9}$/.test(req.query.report),
            'Enter a valid report ID.');
        return res.redirect('/program/report-review/' + req.query.report);
    }));

    for (const [path, audience, report] of [
        ['/appeals/:caseId', 'customer', false], ['/review/:caseId', 'staff', false],
        ['/report-requests/:caseId', 'customer', true], ['/report-review/:caseId', 'staff', true]
    ]) {
        const scope = req => report ? reportRef(req.params.caseId) : req.params.caseId;
        const renderCase = async (req, res, actor, checkResult = null) => {
            const data = await checks.requests(scope(req), actor, audience, req.query.page);
            const affiliations = report && audience === 'staff' && req.query.affiliations === '1'
                ? await checks.reportAffiliations(req.params.caseId, actor, req.query.affiliationPage) : null;
            return res.render('program/verification', { ...data, audience, sources, sourceNames, explanations,
                path: req.baseUrl + req.path, affiliations, checkResult });
        };
        router.get(path, wrap(renderCase));
        router.post(path, wrap(async (req, res, actor) => {
            const review = scope(req);
            const { action, slug, product, source, id } = req.body;
            if (report && audience === 'staff' && action === 'check-scope') {
                const result = await checks.reportCheck(req.params.caseId, actor, slug, product || 'general', source || undefined,
                    req.body.notify === 'yes');
                return renderCase(req, res, actor, result);
            }
            if (!report && action === 'create') {
                await checks.create(review, actor, audience, slug, product, source);
            } else if (audience === 'staff') {
                choice(action, ['check', 'invalidate'], 'staff verification action');
                if (action === 'check') await checks.discordCheck(review, actor, id);
                else await checks.invalidate(review, actor, id, req.body.confirm === 'yes');
            } else {
                const data = await checks.customerAction(review, actor, id, action);
                if (data) {
                    const destination = data.source === 'store' ? 'the organization’s official store in your signed-in session' :
                        'an authorized representative through the organization’s official support channel';
                    return res.render('program/secret', { heading: 'Verification code', secret: data.code,
                        details: 'Share this code only with ' + destination + '. It authorizes a result for ' +
                            data.name + ' and product ' + data.product + '.', expiresAt: data.expiresAt, back: req.baseUrl + req.path });
                }
            }
            return res.redirect(303, req.baseUrl + req.path);
        }));
    }
    router.use((req, res, next) => next(new ProgramError(404, 'not_found', 'Program page not found.')));
    router.use((error, req, res, next) => fail(error, res, false, config));
    app.use('/program', router);
}

module.exports = { api, website };
