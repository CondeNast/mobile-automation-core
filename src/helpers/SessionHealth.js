'use strict';

function isSessionUnavailable(error) {
    const seen = new Set();
    for (let current = error; current && !seen.has(current); current = current.cause) {
        seen.add(current);
        const text = typeof current === 'string' ? current
            : [current.name, current.message, current.error, current.code].filter(value => typeof value === 'string').join(' ');
        if (/session[- ]not[- ]found|invalid session id|unable to find the session info|session.*quit already/i.test(text)) return true;
        if (typeof current !== 'object') break;
    }
    return false;
}

function isTransportTimeout(error) {
    const seen = new Set();
    for (let current = error; current && !seen.has(current); current = current.cause) {
        seen.add(current);
        const message = typeof current === 'string' ? current : String(current.message || '');
        if (/timeout awaiting ['"]?response|request timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(message) ||
            ['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(current.code)) return true;
        if (typeof current !== 'object') break;
    }
    return false;
}

function isConnectionRefused(error) {
    const seen = new Set();
    for (let current = error; current && !seen.has(current); current = current.cause) {
        seen.add(current);
        const text = typeof current === 'string' ? current : `${current.code || ''} ${current.message || ''}`;
        if (/ECONNREFUSED|connect: connection refused/i.test(text)) return true;
        if (typeof current !== 'object') break;
    }
    return false;
}

function recordSessionFailure(browser, error) {
    if (isSessionUnavailable(error)) browser.__sessionUnavailable = true;
    if (isTransportTimeout(error) || isConnectionRefused(error)) browser.__sessionUnresponsive = true;
}

function toReportableError(error, context) {
    const message = typeof error?.message === 'string' ? error.message
        : typeof error === 'string' ? error : 'Unknown error';
    const clean = new Error(context ? `${context}: ${message}` : message);
    clean.name = typeof error?.name === 'string' ? error.name : 'Error';
    // Never retain request/response/agent/cause objects: WDIO sends these errors
    // to another process through JSON and HTTP client errors can contain cycles.
    if (typeof error?.stack === 'string') clean.stack += `\nOriginal stack:\n${error.stack}`;
    return clean;
}

module.exports = { isSessionUnavailable, isTransportTimeout, isConnectionRefused, recordSessionFailure, toReportableError };
