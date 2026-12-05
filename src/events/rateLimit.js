const chalk = require('chalk');
const ms = require('ms');
module.exports = async(client, con, rateLimitData) => {
    console.log('Rate limit hit:\n', rateLimitData);
};