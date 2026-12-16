const { createHash, randomBytes } = require('node:crypto');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const tiers = ['affiliate', 'partner'];
const statuses = ['pending', 'active', 'suspended', 'removed'];
const sources = ['discord', 'store', 'manual'];

class ProgramError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function requireValue(condition, message, status = 400, code = 'invalid_input') {
    if (!condition) throw new ProgramError(status, code, message);
}

function choice(value, choices, name) {
    requireValue(choices.includes(value), 'Choose a valid ' + name + '.');
    return value;
}

function label(value, max, name, optional = false) {
    requireValue(typeof value === 'string', 'Enter a valid ' + name + '.');
    const trimmed = value.trim();
    requireValue((optional || trimmed.length > 0) && trimmed.length <= max &&
        !/[\u0000-\u001f\u007f]/u.test(trimmed), 'Enter a valid ' + name + ' (up to ' + max + ' characters).');
    return trimmed;
}

function identifier(value, name = 'organization slug') {
    requireValue(typeof value === 'string' && value === value.trim() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
        value.length <= 48, 'Enter a valid ' + name + ' using lowercase letters, numbers, and hyphens.');
    return value;
}

function isDiscordId(value) {
    return typeof value === 'string' && value === value.trim() && /^[1-9][0-9]{16,19}$/.test(value) &&
        BigInt(value) <= 18446744073709551615n;
}

function discordId(value) {
    requireValue(isDiscordId(value), 'Enter a valid Discord ID.');
    return value;
}

function idList(value, max) {
    requireValue(typeof value === 'string', 'Enter comma-separated Discord IDs.');
    const entries = [...new Set(value.split(',').map(id => id.trim()).filter(Boolean))];
    requireValue(entries.length > 0 && entries.length <= max, 'Enter between 1 and ' + max + ' Discord IDs.');
    return entries.map(discordId).sort();
}

function httpsUrl(value) {
    requireValue(typeof value === 'string' && value.length <= 500, 'Enter a valid HTTPS URL.');
    let url;
    try { url = new URL(value); } catch { /* Report the same validation error below. */ }
    requireValue(url?.protocol === 'https:' && !url.username && !url.password &&
        url.href.length <= 500 && !/[\u0000-\u0020\u007f\\]/u.test(value), 'Enter a valid HTTPS URL.');
    return url.href;
}

function logoUrl(value) {
    const url = httpsUrl(value);
    requireValue(/\.(?:png|jpe?g|webp|gif|avif)$/i.test(new URL(url).pathname),
        'Use an HTTPS logo URL ending in PNG, JPEG, WebP, GIF, or AVIF.');
    return url;
}

function pageNumber(value = 1) {
    requireValue((typeof value === 'string' && /^[1-9][0-9]{0,3}$/.test(value)) ||
        Number.isInteger(value) && value >= 1 && value <= 9999, 'Enter a page between 1 and 9999.');
    return Number(value);
}

function digest(value) {
    return createHash('sha256').update(value).digest();
}

function token(prefix) {
    return prefix + randomBytes(32).toString('base64url');
}

function tokenDigest(value, prefix, status = 400) {
    requireValue(typeof value === 'string' && value.length === prefix.length + 43 && value.startsWith(prefix) &&
        /^[A-Za-z0-9_-]{43}$/.test(value.slice(prefix.length)), 'Invalid ' +
        (status === 401 ? 'store credential.' : 'verification code.'), status,
        status === 401 ? 'invalid_credential' : 'invalid_code');
    return digest(value);
}

module.exports = {
    HOUR, DAY, tiers, statuses, sources, ProgramError, requireValue, choice, label, identifier,
    isDiscordId, discordId, idList, httpsUrl, logoUrl, pageNumber, token, tokenDigest, digest
};
