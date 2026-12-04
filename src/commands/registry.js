const ban = require('./slash/ban');
const staff = require('./slash/staffadd');

const commands = [
    require('./slash/announce'), require('./slash/appeal'), ban, require('./slash/credits'),
    require('./slash/help'), require('./slash/invite'), require('./slash/ping'), require('./slash/report'),
    require('./slash/review'), require('./slash/search'), require('./slash/settings'), staff, staff.remove, ban.unban,
];
module.exports = new Map(commands.map(command => [command.info.name, command]));
