const chalk = require('chalk');
const ms = require('ms');
module.exports = async(client, con, rateLimitData) => {
    if(client.config.debugmode) console.log('Rate limit hit:\n', rateLimitData);
};
