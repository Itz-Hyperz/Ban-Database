const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const isId = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
function id(value) {
    if (!isId(value)) throw new RequestError(400, 'Enter a valid Discord ID.');
    return value;
}

function recordId(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) {
        throw new RequestError(400, 'Enter a valid record ID.');
    }
    return Number(value);
}

function text(value, max = 1000) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
        throw new RequestError(400, `Enter text between 1 and ${max} characters.`);
    }
    return value.trim();
}

function evidenceURL(value) {
    if (typeof value !== 'string' || value.length > 1000 || !/^https?:\/\//i.test(value) ||
        /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
    try {
        const url = new URL(value);
        return url.hostname && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
}

function evidence(value, multiple = false) {
    const links = text(value).split(/\s+/);
    if ((!multiple && links.length !== 1) || links.length > 5 || links.some(link => !evidenceURL(link))) {
        throw new RequestError(400, 'Enter valid HTTP or HTTPS evidence links.');
    }
    return links.join(' ');
}

function flag(value) {
    if (value === '1' || value === 1 || value === true) return 1;
    if (value === '0' || value === 0 || value === false) return 0;
    throw new RequestError(400, 'Choose a valid setting.');
}

const randomToken = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
function matchesToken(value, expected) {
    return typeof value === 'string' && value.length === 43 && typeof expected === 'string' &&
        expected.length === 43 && timingSafeEqual(Buffer.from(hash(value), 'hex'), Buffer.from(hash(expected), 'hex'));
}

function log(event, error, context = {}) {
    const rawCode = error?.code ?? error?.status;
    const errorCode = typeof rawCode === 'number' ? rawCode :
        (typeof rawCode === 'string' && /^(?:ER_[A-Z_]+|ECONNREFUSED|ETIMEDOUT|EACCES|ENOTFOUND)$/.test(rawCode) ? rawCode : undefined);
    // Only pass application-generated metadata such as actor, record and guild IDs.
    const entry = JSON.stringify({ time: new Date().toISOString(), event, ...context, errorCode });
    if (error) console.error(entry);
    else console.log(entry);
}

const isOwner = (config, userId) => isId(userId) && config.botOwners.includes(userId);

module.exports = { RequestError, id, isId, recordId, text, evidenceURL, evidence, flag, randomToken, hash, matchesToken, log, isOwner };
