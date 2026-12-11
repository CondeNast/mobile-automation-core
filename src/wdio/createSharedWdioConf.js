'use strict';

const fs   = require('fs');
const path = require('path');
const { recordSessionFailure } = require('../helpers/SessionHealth');

/**
 * Returns a WebdriverIO shared config object suitable for spreading into an
 * app-level wdio.conf.js.
 *
 * All framework behaviour (Jasmine, ReportManager hooks, LambdaTest
 * lambda-status, beforeTest/afterTest) lives here so individual app repos
 * only own LambdaTest capabilities and are free from framework wiring.
 *
 * @param {object} [opts]
 * @param {string} [opts.reportsDir='reports']  Root directory for screenshots.
 * @param {string} [opts.junitDir='junit-results']  Root directory for JUnit output.
 * @param {string} [opts.projectDir=process.cwd()]  Consuming repository root.
 * @param {string} [opts.specsGlob='./test/specs/**\/*.spec.js']  Spec glob.
 * @returns {object}  WebdriverIO config fragment.
 */
function createSharedWdioConf(opts = {}) {
    const reportsDir = opts.reportsDir || 'reports';
    const junitDir   = opts.junitDir   || 'junit-results';
    const projectDir = path.resolve(opts.projectDir || process.cwd());
    const specsGlob  = opts.specsGlob  || './test/specs/**/*.spec.js';

    const jasmineTimeoutMs = Number(
        process.env.WDIO_JASMINE_TIMEOUT_MS ||
        process.env.HOME_TAB_TIMEOUT_MS     ||
        30 * 60 * 1000
    );
    const specFileRetries = Number(process.env.WDIO_SPEC_FILE_RETRIES || 0);

    if (!Number.isFinite(jasmineTimeoutMs) || jasmineTimeoutMs <= 0) {
        throw new Error(
            `WDIO_JASMINE_TIMEOUT_MS must be a positive number; ` +
            `received "${process.env.WDIO_JASMINE_TIMEOUT_MS || process.env.HOME_TAB_TIMEOUT_MS}"`
        );
    }
    if (!Number.isInteger(specFileRetries) || specFileRetries < 0) {
        throw new Error(
            `WDIO_SPEC_FILE_RETRIES must be a non-negative integer; ` +
            `received "${process.env.WDIO_SPEC_FILE_RETRIES}"`
        );
    }

    return {
        runner: 'local',
        port:   4723,

        specs:   [specsGlob],
        exclude: [],

        maxInstances: 1,

        logLevel: process.env.WDIO_LOG_LEVEL || 'info',

        bail: 0,

        specFileRetries,
        specFileRetriesDelay: 5,

        waitforTimeout:        30000,
        connectionRetryTimeout: 180000,
        connectionRetryCount:   3,

        framework: 'jasmine',
        jasmineOpts: {
            defaultTimeoutInterval: jasmineTimeoutMs,
        },

        reporters: [
            ['spec', { addConsoleLogs: true }],
        ],

        // Runs once when a spec file starts.
        // Creates a ReportManager and attaches it to `browser.__reportManager`.
        before: async function (capabilities, specs) {
            const ReportManager = require('../reporting/ReportManager');

            const ltOpts     = capabilities['lt:options'] || {};
            const platform   = (capabilities.platformName || process.env.PLATFORM || 'unknown').toLowerCase();
            const deviceName = ltOpts.deviceName || 'local';
            const sessionId  = browser.sessionId || '';
            const appBuild   = process.env.APP_BUILD || (ltOpts.app || '').split('/').pop() || '';
            const specFile   = path.basename(specs[0]);

            browser.__sessionUnavailable   = false;
            browser.__sessionUnresponsive  = false;
            browser.__reportManager = new ReportManager({
                platform,
                deviceName,
                sessionId,
                appBuild,
                specFile,
                component: specFile.replace(/\.spec\.js$/, ''),
                projectDir,
                reportsDir,
                junitDir,
            });

            console.log(`[ReportManager] Initialized for ${specFile} on ${deviceName} (${platform})`);
        },

        // Runs once when a spec file finishes.
        // Finalizes reports and updates the LambdaTest session status.
        after: async function (result, capabilities, specs) {
            if (!browser.__reportManager) return;
            const rm = browser.__reportManager;

            const summary = await rm.finalize().catch(err => {
                console.error('[ReportManager] finalize error:', err.message);
                return { total: 0, passed: 0, failed: 1, assertionTotal: 0, assertionFailed: 0 };
            });

            const runnerFailed = typeof result === 'number'
                ? result !== 0
                : result === false || result?.passed === false;
            const ltStatus = summary.failed === 0 && !summary.missing && !runnerFailed ? 'passed' : 'failed';
            const ltReason =
                `Spec ${runnerFailed ? 'failed' : 'passed'} | ` +
                `GAM ${summary.passed}/${summary.total} ads passed | ` +
                `Assertions ${summary.assertionTotal - summary.assertionFailed}/${summary.assertionTotal}`;

            if (!browser.__sessionUnavailable && !browser.__sessionUnresponsive) {
                await browser
                    .executeScript('lambda-status', { status: ltStatus, reason: ltReason })
                    .catch(error => recordSessionFailure(browser, error));
            }

            console.log(`[ReportManager] Finalized — ${ltReason}`);
        },

        beforeTest: async function (test) {
            const rm = browser.__reportManager;
            if (!rm) return;
            rm.logger.stepStart({
                stage:    `TEST: ${test.fullName || test.description}`,
                category: 'SETUP',
            });
        },

        afterTest: async function (test, context, { error, passed }) {
            const rm = browser.__reportManager;
            if (rm && rm.logger._active) {
                if (passed) {
                    rm.logger.stepPass(rm.logger._active);
                } else {
                    let screenshotPath = rm.__lastFailureScreenshot || '';
                    rm.__lastFailureScreenshot = null;

                    if (!screenshotPath) {
                        try {
                            const screenshotName = `${Date.now()}.png`;
                            const screenshotDir  = path.resolve(projectDir, reportsDir, 'screenshots');
                            await fs.promises.mkdir(screenshotDir, { recursive: true });
                            await browser.saveScreenshot(path.join(screenshotDir, screenshotName));
                            screenshotPath = `${reportsDir}/screenshots/${screenshotName}`;
                        } catch (screenshotError) {
                            console.error(
                                `[ReportManager] Could not persist test failure screenshot: ` +
                                screenshotError.message
                            );
                        }
                    }

                    rm.logger.stepFail(rm.logger._active, {
                        reason:     error ? error.message : 'Test failed',
                        category:   'VALIDATION',
                        error,
                        screenshot: screenshotPath || undefined,
                    });
                }
            } else if (error) {
                await browser.takeScreenshot().catch(() => {});
            }
        },
    };
}

module.exports = createSharedWdioConf;
