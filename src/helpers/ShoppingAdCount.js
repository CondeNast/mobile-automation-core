'use strict';

// --target-ads remains an alias for existing discovery commands.
function readShoppingAdCount(argv) {
    let count = null;
    for (let i = 0; i < argv.length; i++) {
        const match = /^(--ads|--target-ads)(?:=(.*))?$/.exec(argv[i]);
        if (!match) continue;
        if (count !== null) throw new Error('Specify the ad count once, using --ads <count>');
        const raw = match[2] === undefined ? argv[++i] : match[2];
        const value = Number(raw);
        if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim()) || !Number.isSafeInteger(value)) {
            throw new Error(`${match[1]} must be a positive integer. Example: --ads 10`);
        }
        count = value;
    }
    return count;
}

module.exports = readShoppingAdCount;
