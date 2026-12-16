const { join } = require('node:path');
const express = require('express');
const { api } = require('./web');

function programHttp(program) {
    const app = express();
    app.set('trust proxy', program.settings.trustedProxies);
    app.use('/api/v1', api(program));
    app.use('/program/assets', express.static(join(__dirname, '..', 'dashboard', 'public', 'assets')));
    return app;
}

function mountWebsite(app, client, auth) {
    const router = express.Router();
    router.use('/program', auth);
    router.use((req, res, next) => client.program.pages(req, res, next));
    app.use((req, res, next) => client.program ? router(req, res, next) : next());
}

module.exports = { programHttp, mountWebsite };
