module.exports = async function(client, con, app) {
    return require('../dashboard/routing.js')(client, con, app);
};
