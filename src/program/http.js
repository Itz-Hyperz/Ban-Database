const { join } = require('node:path');
const express = require('express');
const session = require('express-session');
const { Passport } = require('passport');
const { Strategy } = require('passport-discord-faxes');
const ProgramSessionStore = require('./session-store');
const { api, website } = require('./web');
const { HOUR, isDiscordId } = require('./validation');

function programHttp(client) {
    const { db, settings } = client.program;
    const app = express();
    const passport = new Passport();
    app.set('trust proxy', settings.trustedProxies || 'loopback');
    app.set('views', join(__dirname, '..', 'dashboard', 'views'));
    app.set('view engine', 'ejs');
    app.use('/api/v1', api(client.program));
    app.use('/program/assets', express.static(join(__dirname, '..', 'dashboard', 'public', 'assets')));

    passport.serializeUser((user, done) => done(null, user.id));
    passport.deserializeUser((id, done) => done(null, isDiscordId(id) ? { id } : false));
    passport.use(new Strategy({
        clientID: client.config.website.oauthId,
        clientSecret: client.config.website.oauthToken,
        callbackURL: settings.origin + '/program/auth/discord/callback',
        scope: ['identify'],
        state: true
    }, (accessToken, refreshToken, profile, done) => done(null, isDiscordId(profile.id) ? { id: profile.id } : false)));

    app.use('/program', (req, res, next) => {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        if (!req.secure) return res.status(403).send('Open this page over HTTPS.');
        return next();
    }, session({
        name: '__Host-ptd-program',
        secret: settings.sessionSecret,
        store: new ProgramSessionStore(db),
        saveUninitialized: false,
        resave: false,
        cookie: { maxAge: 8 * HOUR, secure: true, httpOnly: true, sameSite: 'lax', path: '/' }
    }), passport.initialize(), passport.session());

    app.get('/program/auth/discord', passport.authenticate('discord'));
    app.get('/program/auth/discord/callback', (req, res, next) => passport.authenticate('discord', (error, user) => {
        if (error) return next(error);
        if (!user) return res.status(403).send('Sign-in could not be verified. Start again from the program page.');
        const destination = req.session.loginRef;
        return req.logIn(user, loginError => {
            if (loginError) return next(loginError);
            return res.redirect(typeof destination === 'string' && destination.startsWith('/program/') ? destination : '/partners');
        });
    })(req, res, next));
    website(app, client);
    app.use('/program', (error, req, res, next) => {
        console.error('[PTD Program] Sign-in or session request failed.');
        res.status(503).send('The organization program is temporarily unavailable.');
    });
    return app;
}

module.exports = programHttp;
