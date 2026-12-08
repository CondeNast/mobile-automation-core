'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

// CI environment injected by GitHub Actions via HyperExecute --vars
const CI_RUN_NUMBER = process.env.CI_RUN_NUMBER || '';
const CI_BRANCH     = process.env.CI_BRANCH     || '';
const CI_REPO       = process.env.GITHUB_REPOSITORY || '';

function friendlySpec(specFile) {
    if (!specFile || specFile === 'aggregate') return specFile || 'Unknown';
    return specFile
        .replace(/\.spec\.js$/, '')
        .split('/').pop()
        .replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());
}

function friendlyPlatform(platform) {
    if (!platform) return 'Unknown';
    return platform.toLowerCase() === 'ios' ? 'iOS' : 'Android';
}

// Determine Allure status for an ad context.
// MISSING = no assertions at all (ad was never found on screen) → 'broken'
// FAILED  = one or more assertion failures                       → 'failed'
// PASSED                                                         → 'passed'
function adStatus(ctx) {
    if (ctx.assertions.length === 0) return 'broken';
    return ctx.passed() ? 'passed' : 'failed';
}

// Map an individual assertion status string to an Allure status.
function assertionStatus(s) {
    if (s === 'PASSED')  return 'passed';
    if (s === 'FAILED')  return 'failed';
    return 'skipped';
}

/**
 * Writes one Allure result file per ad so the Allure report shows:
 *   - each ad as an individual test case (filterable by passed/failed/missing)
 *   - assertions grouped by category as steps within each test case
 *   - expected vs actual values on failed assertion steps
 *
 * Output: N files in outputDir (one per ad), plus one environment.properties
 * file carrying run metadata.
 */
class AllureWriter {
    constructor(outputDir) {
        this.outputDir = outputDir;
    }

    async write(run, adContexts, summary) {
        fs.mkdirSync(this.outputDir, { recursive: true });
        this._writeCategories();
        this._writeExecutor(run);
        this._writeEnvironment(run, summary);
        // Run Summary is intentionally NOT written as an Allure test case —
        // it would inflate the ad count. Scorecard data lives in
        // environment.properties (Allure Environment widget) and in the
        // custom HTML report (reports/html-report/index.html).
        for (const ctx of adContexts) {
            this._writeAdResult(run, ctx);
        }
        console.log(
            `[AllureWriter] → ${this.outputDir}` +
            ` (${adContexts.length} ad test cases,` +
            ` ${summary.passed} passed / ${summary.failed} failed)`
        );
    }

    // categories.json — renames Allure's generic "broken" bucket to "Ads Not Found"
    // and labels failed/passed buckets with ad-domain language.
    _writeCategories() {
        const categories = [
            {
                name:            'Ads Not Found',
                matchedStatuses: ['broken'],
                messageRegex:    '.*MISSING.*',
            },
            {
                name:            'Ads With Failures',
                matchedStatuses: ['failed'],
            },
            {
                name:            'Ads Passed',
                matchedStatuses: ['passed'],
            },
        ];
        fs.writeFileSync(
            path.join(this.outputDir, 'categories.json'),
            JSON.stringify(categories, null, 2),
            'utf8'
        );
    }

    // executor.json — adds a CI context banner at the top of the Allure report
    // (build name, run number, link back to GitHub Actions).
    _writeExecutor(run) {
        const buildOrder = CI_RUN_NUMBER ? parseInt(CI_RUN_NUMBER, 10) : Date.now();
        const buildName  = CI_RUN_NUMBER
            ? `${run.appBuild || run.app || 'unknown'} · ${friendlyPlatform(run.platform)} #${CI_RUN_NUMBER}`
            : `${run.appBuild || run.app || 'unknown'} · ${friendlyPlatform(run.platform)}`;
        const buildUrl = CI_RUN_NUMBER
            ? `https://github.com/${CI_REPO}/actions/runs/${CI_RUN_NUMBER}`
            : undefined;

        const executor = {
            name:        'GitHub Actions',
            type:        'github',
            buildName,
            buildOrder,
            ...(buildUrl ? { buildUrl } : {}),
            reportName:  'Allure Report',
        };
        fs.writeFileSync(
            path.join(this.outputDir, 'executor.json'),
            JSON.stringify(executor, null, 2),
            'utf8'
        );
    }

    // Writes a single "Run Summary" test case that acts as a management scorecard.
    // It shows pass/fail/missing counts as steps so management can open one item
    // and understand the whole run without reading individual ad results.
    _writeSummaryResult(run, adContexts, summary) {
        const uuid      = crypto.randomUUID();
        const fp        = friendlyPlatform(run.platform);
        const spec      = friendlySpec(run.specFile);
        const total     = adContexts.length;
        const missing   = adContexts.filter(c => c.assertions.length === 0).length;
        const failed    = adContexts.filter(c => c.assertions.length > 0 && !c.passed()).length;
        const passed    = adContexts.filter(c => c.assertions.length > 0 && c.passed()).length;
        const passRate  = total > 0 ? Math.round((passed / total) * 100) : 0;
        const overallStatus = passed === total ? 'passed' : 'failed';

        const assertTotal   = summary.assertionTotal  || 0;
        const assertFailed  = summary.assertionFailed || 0;
        const assertPassed  = assertTotal - assertFailed;

        // Each count line is a step so the scorecard is scannable in the step list.
        const steps = [
            this._summaryStep(`Ads Passed`,         `${passed} of ${total} (${passRate}%)`,  passed === total ? 'passed' : 'failed'),
            this._summaryStep(`Ads With Failures`,  `${failed} of ${total}`,                 failed > 0       ? 'failed' : 'passed'),
            this._summaryStep(`Ads Not Found`,       `${missing} of ${total}`,                missing > 0      ? 'failed' : 'passed'),
            this._summaryStep(`Assertions Passed`,  `${assertPassed} of ${assertTotal}`,     assertFailed > 0 ? 'failed' : 'passed'),
            this._summaryStep(`Assertions Failed`,  `${assertFailed} of ${assertTotal}`,     assertFailed > 0 ? 'failed' : 'passed'),
        ];

        const result = {
            uuid,
            historyId: `${run.platform}/${run.specFile}/__summary`,
            name:     `Run Summary — ${spec}`,
            fullName: `${fp}/${spec}/__summary`,
            status:   overallStatus,
            stage:    'finished',
            start:    run.startedAt || Date.now(),
            stop:     Date.now(),
            statusDetails: overallStatus === 'failed'
                ? { message: `${failed} ads failed, ${missing} ads not found (${passRate}% pass rate)` }
                : { message: `All ${total} ads passed` },
            labels: [
                { name: 'parentSuite', value: fp },
                { name: 'suite',       value: spec },
                { name: 'subSuite',    value: 'RUN SUMMARY' },
                { name: 'feature',     value: 'GAM Ad Validation' },
                { name: 'story',       value: 'Run Summary' },
                { name: 'tag',         value: 'SUMMARY' },
                { name: 'platform',    value: run.platform },
                { name: 'device',      value: run.deviceName },
            ],
            parameters: [
                { name: 'Spec',           value: spec },
                { name: 'Total Ads',      value: String(total) },
                { name: 'Pass Rate',      value: `${passRate}%` },
                { name: 'Device',         value: run.deviceName || '' },
                { name: 'Platform',       value: fp },
                ...(CI_RUN_NUMBER ? [{ name: 'CI Run', value: `#${CI_RUN_NUMBER}` }] : []),
                ...(CI_BRANCH     ? [{ name: 'Branch', value: CI_BRANCH }] : []),
            ],
            steps,
            attachments: [],
        };

        fs.writeFileSync(
            path.join(this.outputDir, `${uuid}-result.json`),
            JSON.stringify(result, null, 2),
            'utf8'
        );
    }

    _summaryStep(name, value, status) {
        return {
            name:    `${name}: ${value}`,
            status,
            stage:   'finished',
            statusDetails: {},
            steps:       [],
            attachments: [],
            parameters:  [],
        };
    }

    // Write Allure environment.properties so run metadata appears in the
    // "Environment" widget on the Allure report overview page.
    _writeEnvironment(run, summary) {
        const total      = summary.total    || 0;
        const passed     = summary.passed   || 0;
        const passRate   = total > 0 ? `${Math.round((passed / total) * 100)}%` : '0%';
        const assertTotal  = summary.assertionTotal  || 0;
        const assertFailed = summary.assertionFailed || 0;
        const assertPassed = assertTotal - assertFailed;

        const lines = [
            // Device & app
            `Platform=${run.platform || ''}`,
            `Device=${run.deviceName || ''}`,
            `AppBuild=${run.appBuild || ''}`,
            `SpecFile=${run.specFile || ''}`,
            `RunId=${run.runId || ''}`,
            // Ad results
            `Ads.Total=${total}`,
            `Ads.Passed=${passed}`,
            `Ads.Failed=${summary.failed || 0}`,
            `Ads.PassRate=${passRate}`,
            // Assertions
            `Assertions.Total=${assertTotal}`,
            `Assertions.Passed=${assertPassed}`,
            `Assertions.Failed=${assertFailed}`,
            // CI context (populated when run via GitHub Actions + HyperExecute)
            ...(CI_RUN_NUMBER ? [`CI.RunId=${CI_RUN_NUMBER}`]           : []),
            ...(CI_BRANCH     ? [`CI.Branch=${CI_BRANCH}`]             : []),
            ...(CI_REPO       ? [`CI.Repository=${CI_REPO}`]           : []),
        ];
        fs.writeFileSync(
            path.join(this.outputDir, 'environment.properties'),
            lines.join('\n') + '\n',
            'utf8'
        );
    }

    _writeAdResult(run, ctx) {
        const uuid   = crypto.randomUUID();
        const status = adStatus(ctx);
        const fp     = friendlyPlatform(run.platform);
        const spec   = friendlySpec(run.specFile);

        // Group assertions by category, preserving insertion order.
        const byCategory = {};
        for (const a of ctx.assertions) {
            if (!byCategory[a.category]) byCategory[a.category] = [];
            byCategory[a.category].push(a);
        }

        // Build category-level steps. Each category is a step; individual
        // assertions are sub-steps inside it.
        const categorySteps = Object.entries(byCategory).map(([cat, assertions]) => {
            const catPassed  = assertions.filter(a => a.status === 'PASSED').length;
            const catFailed  = assertions.filter(a => a.status === 'FAILED').length;
            const catSkipped = assertions.filter(a => a.status === 'SKIPPED').length;
            const catStatus  = catFailed > 0 ? 'failed' : catSkipped === assertions.length ? 'skipped' : 'passed';

            const assertionSteps = assertions.map(a => ({
                name:    `${a.name}`,
                status:  assertionStatus(a.status),
                stage:   'finished',
                statusDetails: a.status === 'FAILED'
                    ? { message: `Expected: ${String(a.expected)}`, trace: `Actual: ${String(a.actual)}` }
                    : {},
                steps:       [],
                attachments: [],
                parameters:  [
                    { name: 'expected', value: String(a.expected) },
                    { name: 'actual',   value: String(a.actual ?? 'null') },
                    { name: 'status',   value: a.status },
                ],
            }));

            return {
                name:    `${cat}  (${catPassed}✓ ${catFailed}✗ ${catSkipped}–)`,
                status:  catStatus,
                stage:   'finished',
                statusDetails: catFailed > 0
                    ? { message: `${catFailed} assertion(s) failed in ${cat}` }
                    : {},
                steps:       assertionSteps,
                attachments: [],
                parameters:  [],
            };
        });

        // Top-level status message for failed / missing ads.
        let statusDetails = {};
        if (status === 'broken') {
            statusDetails = { message: 'Ad was not found on screen (MISSING)' };
        } else if (status === 'failed') {
            const failCount = ctx.assertions.filter(a => a.status === 'FAILED').length;
            const failNames = ctx.assertions
                .filter(a => a.status === 'FAILED')
                .map(a => a.name)
                .join(', ');
            statusDetails = {
                message: `${failCount} assertion(s) failed: ${failNames}`,
            };
        }

        const counts = {
            total:   ctx.assertions.length,
            passed:  ctx.assertions.filter(a => a.status === 'PASSED').length,
            failed:  ctx.assertions.filter(a => a.status === 'FAILED').length,
            skipped: ctx.assertions.filter(a => a.status === 'SKIPPED').length,
        };

        const result = {
            uuid,
            historyId: `${run.platform}/${run.specFile}/${ctx.adId}`,
            name:     ctx.displayName && ctx.displayName !== ctx.adId
                ? `${ctx.adId}  (${ctx.displayName})`
                : ctx.adId,
            fullName: `${fp}/${spec}/${ctx.adId}`,
            status,
            stage:    'finished',
            start:    ctx.startedAt || run.startedAt,
            stop:     Date.now(),
            statusDetails,
            labels: [
                { name: 'parentSuite', value: fp },
                { name: 'suite',       value: spec },
                { name: 'subSuite',    value: status === 'broken' ? 'MISSING' : status.toUpperCase() },
                // No 'feature' label — adding one creates a separate "Behaviors" suite in
                // LambdaTest's Allure rendering, making each ad appear twice (iOS suite +
                // GAM Ad Validation suite) and doubling the displayed test-case count.
                { name: 'platform',    value: run.platform },
                { name: 'device',      value: run.deviceName },
                { name: 'build',       value: run.appBuild || '' },
                { name: 'tag',         value: status === 'broken' ? 'MISSING' : status === 'failed' ? 'FAILED' : 'PASSED' },
            ],
            parameters: [
                { name: 'Ad ID',    value: ctx.adId },
                { name: 'Device',   value: run.deviceName || '' },
                { name: 'Platform', value: fp },
                { name: 'Passed',   value: String(counts.passed) },
                { name: 'Failed',   value: String(counts.failed) },
                { name: 'Skipped',  value: String(counts.skipped) },
            ],
            steps:       status === 'broken' ? [] : categorySteps,
            attachments: [],
        };

        fs.writeFileSync(
            path.join(this.outputDir, `${uuid}-result.json`),
            JSON.stringify(result, null, 2),
            'utf8'
        );
    }
}

module.exports = AllureWriter;
