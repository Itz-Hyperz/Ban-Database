const express = require('express');

module.exports = function mount(client, app, initialize = (bot, routes) => require('./index').start(bot, routes)) {
    // Reserve the route position before the dashboard installs its catch-all.
    const routes = express();
    app.use(routes);
    return Promise.resolve().then(() => initialize(client, routes)).then(pool => {
        if (pool) app.locals.programEnabled = true;
    }).catch(error => {
        console.error('[PTD Program] Startup failed. ' + (error.code || error.message));
    });
};
