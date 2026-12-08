'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Writes JUnit XML with one <testcase> per ad.
 * All failure messages are concatenated into a single <failure> element for
 * maximum CI compatibility (Jenkins, GitHub Actions, GitLab all handle one).
 */
class JUnitWriter {
    constructor(outputDir) {
        this.outputDir = outputDir;
    }

    async write(run, adContexts, summary) {
        fs.mkdirSync(this.outputDir, { recursive: true });

        const cases = adContexts.map(ctx => this._testcase(ctx, run)).join('\n');
        const xml = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            `<testsuite name="GAM Ad Assertions" tests="${adContexts.length}" failures="${summary.failed}" timestamp="${new Date(run.startedAt).toISOString()}" hostname="${run.deviceName}">`,
            cases,
            '</testsuite>',
        ].join('\n');

        const dest = path.join(this.outputDir, 'junit.xml');
        fs.writeFileSync(dest, xml, 'utf8');
        console.log(`[JUnitWriter] → ${dest}`);
    }

    _testcase(ctx, run) {
        const name = esc(ctx.adId);
        const classname = esc(`${run.platform}.${run.specFile || 'gam'}`);
        const failedAssertions = ctx.assertions.filter(a => a.status === 'FAILED');

        if (failedAssertions.length === 0) {
            return `  <testcase name="${name}" classname="${classname}"/>`;
        }

        const msg = failedAssertions
            .map(a => `${a.name}: expected=${String(a.expected)} actual=${String(a.actual)}`)
            .join('; ');

        return [
            `  <testcase name="${name}" classname="${classname}">`,
            `    <failure message="${esc(msg)}">${esc(msg)}</failure>`,
            `  </testcase>`,
        ].join('\n');
    }
}

function esc(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

module.exports = JUnitWriter;
