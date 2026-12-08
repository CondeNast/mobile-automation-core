'use strict';

const fs = require('fs');
const path = require('path');

class JsonWriter {
    constructor(outputDir) {
        this.outputDir = outputDir;
    }

    async write(run, adContexts, summary) {
        fs.mkdirSync(this.outputDir, { recursive: true });
        const entries = new Map();
        for (const ctx of adContexts) {
            entries.set(ctx.adId, ctx.toJSON());
        }
        for (const slot of summary.adCoverage.missingSlots) {
            // Preserve captured validation evidence if coverage metadata ever
            // becomes inconsistent. A real context must never be overwritten
            // by a zero-assertion synthetic MISSING entry.
            if (entries.has(slot)) continue;
            entries.set(slot, {
                adId: slot,
                displayName: slot,
                status: 'MISSING',
                summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
                failures: [],
                assertions: {},
            });
        }

        const ads = {};
        for (const [adId, value] of [...entries].sort(([a], [b]) => compareSlots(a, b))) {
            ads[adId] = value;
        }
        const payload = {
            run: run.toJSON(),
            summary,
            ads,
        };
        const dest = path.join(this.outputDir, 'assertions.json');
        fs.writeFileSync(dest, JSON.stringify(payload, null, 2), 'utf8');
        console.log(`[JsonWriter] → ${dest}`);
    }
}

function compareSlots(a, b) {
    const aMatch = String(a).match(/^(.*?)(-?\d+)$/);
    const bMatch = String(b).match(/^(.*?)(-?\d+)$/);
    if (aMatch && bMatch && aMatch[1] === bMatch[1]) {
        return Number(aMatch[2]) - Number(bMatch[2]);
    }
    return String(a).localeCompare(String(b), undefined, { numeric: true });
}

module.exports = JsonWriter;
