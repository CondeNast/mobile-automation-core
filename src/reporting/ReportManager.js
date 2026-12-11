'use strict';

const path = require('path');
const RunContext = require('./RunContext');
const AssertionContext = require('./AssertionContext');
const ExecutionLogger = require('./ExecutionLogger');
const { JsonWriter, JUnitWriter, AllureWriter, ConsoleWriter } = require('./writers');

/**
 * Facade for the reporting framework. One instance per script run.
 *
 * Usage:
 *   const rm = new ReportManager({ platform, deviceName, sessionId, appBuild, specFile });
 *   const ctx = rm.createAdContext('mid_content_-1');
 *   ctx.assert(...);
 *   await rm.finalize();
 */
class ReportManager {
    /**
     * @param {object} opts - forwarded to RunContext
     */
    constructor(opts) {
        this.run = new RunContext(opts);
        this.adContexts = [];
        this.logger = new ExecutionLogger({
            platform:  opts.platform   || 'unknown',
            component: opts.component  || opts.specFile || 'unknown',
            specFile:  opts.specFile   || '',
            device:    opts.deviceName || '',
        });
        this.coverage = {
            configuredSlots: [],
            observedSlots: [],
            configuredSections: [],
            observedSections: [],
            sectionCoverageComplete: false,
        };
        this._baseAdCoverage = { configuredSlots: [], observedSlots: [] };
        this._scopedAdCoverage = new Map();
        this._finalizePromise = null;
        const projectDir = path.resolve(opts.projectDir || opts.outputRoot || process.cwd());
        const reportsDir = path.resolve(projectDir, opts.reportsDir || 'reports');
        this.outputDir = path.join(reportsDir, this.run.platform, `run-${this.run.runId}`);
        const junitDir = path.join(
            path.resolve(projectDir, opts.junitDir || 'junit-results'),
            this.run.platform,
            `run-${this.run.runId}`
        );

        this._writers = [
            new JsonWriter(this.outputDir),
            // Keep JUnit outside reports/. HyperExecute's Allure collector scans
            // reports recursively and otherwise converts junit.xml into a
            // duplicate "GAM Ad Assertions" suite.
            new JUnitWriter(junitDir),
            // One collection directory only; platform remains an Allure label.
            new AllureWriter(path.join(reportsDir, 'allure-results')),
            new ConsoleWriter(this.logger),
        ];
    }

    /**
     * Create and track an AssertionContext for one ad.
     * @param {string} adId         - canonical slot name, e.g. "mid_content_-1"
     * @param {string} displayName  - human label, e.g. "Ad 1"
     * @returns {AssertionContext}
     */
    createAdContext(adId, displayName = '') {
        const ctx = new AssertionContext(adId, this.run.runId, displayName);
        this.adContexts.push(ctx);
        return ctx;
    }

    /**
     * Discard the most recently created AssertionContext (e.g. a carryover ad
     * that was detected as a duplicate after gamRunner.run() had already recorded it).
     */
    removeLastAdContext() {
        this.adContexts.pop();
    }

    setAdCoverage(configuredSlots = [], observedSlots = []) {
        this._baseAdCoverage = {
            configuredSlots: uniqueStrings(configuredSlots),
            observedSlots: uniqueStrings(observedSlots),
        };
        this._refreshAdCoverage();
    }

    /** Replace one entry point's coverage while retaining every other card/destination. */
    setScopedAdCoverage(scopeId, configuredSlots = [], observedSlots = []) {
        const normalizedScopeId = String(scopeId || '').trim();
        if (!normalizedScopeId) {
            throw new Error('setScopedAdCoverage requires a non-empty scopeId');
        }
        this._scopedAdCoverage.set(normalizedScopeId, {
            configuredSlots: uniqueStrings(configuredSlots),
            observedSlots: uniqueStrings(observedSlots),
        });
        this._refreshAdCoverage();
    }

    _refreshAdCoverage() {
        const configuredSlots = [...this._baseAdCoverage.configuredSlots];
        const observedSlots = [...this._baseAdCoverage.observedSlots];
        for (const scopedCoverage of this._scopedAdCoverage.values()) {
            configuredSlots.push(...scopedCoverage.configuredSlots);
            observedSlots.push(...scopedCoverage.observedSlots);
        }
        this.coverage.configuredSlots = uniqueStrings(configuredSlots);
        this.coverage.observedSlots = uniqueStrings(observedSlots);
    }

    setSectionCoverage(configuredSections = [], observedSections = [], complete = true) {
        this.coverage.configuredSections = uniqueStrings(configuredSections, true);
        this.coverage.observedSections = uniqueStrings(observedSections, true);
        this.coverage.sectionCoverageComplete = Boolean(complete);
    }

    /**
     * Write all reports. Call once, in a finally block, after the run completes.
     * @returns {{ total, passed, failed, assertionTotal, assertionFailed }}
     */
    async finalize() {
        if (this._finalizePromise) return this._finalizePromise;
        this._finalizePromise = this._finalizeOnce();
        return this._finalizePromise;
    }

    async _finalizeOnce() {
        // Coverage is summary metadata, not a GAM assertion. Keep legacy
        // section:* contexts out of every ad-oriented writer defensively.
        const contexts = this._uniqueAdContexts();
        const summary = this._buildSummary(contexts);
        for (const writer of this._writers) {
            try {
                await writer.write(this.run, contexts, summary);
            } catch (err) {
                console.error(`[ReportManager] ${writer.constructor.name} failed:`, err.message);
            }
        }
        return summary;
    }

    _uniqueAdContexts() {
        // Deduplicate by adId — retried ads produce multiple contexts for the same slot;
        // keep only the last (most recent read) to match what JsonWriter outputs.
        const unique = new Map();
        for (const context of this.adContexts) {
            if (!String(context.adId).startsWith('section:')) unique.set(context.adId, context);
        }
        return [...unique.values()];
    }

    _buildSummary(contexts = this._uniqueAdContexts()) {
        const configuredSlots = this.coverage.configuredSlots;
        const configuredSet = new Set(configuredSlots);
        // A validator context can only exist after Ad Debug was opened and its
        // payload was parsed.  Treat that as authoritative observation evidence
        // as well as the traversal's seenSlotNames set.  This prevents a copied
        // and validated ad from being emitted as a synthetic MISSING record if
        // traversal bookkeeping is incomplete at finalization time.
        const contextSlots = contexts
            .map(context => String(context.adId).trim())
            .filter(slot => configuredSet.has(slot));
        const observedSlots = uniqueStrings([
            ...this.coverage.observedSlots.filter(slot => configuredSet.has(slot)),
            ...contextSlots,
        ]);
        const observedSet = new Set(observedSlots);
        const missingSlots = configuredSlots.filter(slot => !observedSet.has(slot));

        const configuredSections = this.coverage.configuredSections;
        const observedSectionSet = new Set(this.coverage.observedSections);
        const observedSections = configuredSections.filter(section => observedSectionSet.has(section));
        const sectionComplete = this.coverage.sectionCoverageComplete;
        const missingSections = sectionComplete
            ? configuredSections.filter(section => !observedSectionSet.has(section))
            : [];

        const total = configuredSlots.length > 0 ? configuredSlots.length : contexts.length;
        const passed = contexts.filter(c => c.passed()).length;
        const failed = contexts.filter(c => !c.passed()).length;
        const missing = missingSlots.length;
        const assertionTotal  = contexts.reduce((n, c) => n + c.assertions.length, 0);
        const assertionFailed = contexts.reduce(
            (n, c) => n + c.assertions.filter(a => a.status === 'FAILED').length, 0
        );
        return {
            total,
            passed,
            failed,
            missing,
            assertionTotal,
            assertionFailed,
            adCoverage: {
                expected: configuredSlots.length || contexts.length,
                observed: configuredSlots.length > 0 ? observedSlots.length : contexts.length,
                missing,
                missingSlots,
            },
            sectionCoverage: {
                configured: configuredSections.length,
                observed: observedSections.length,
                missing: sectionComplete ? missingSections.length : null,
                missingSections,
                ...(!sectionComplete ? { status: 'INCOMPLETE' } : {}),
            },
        };
    }
}

function uniqueStrings(values, uppercase = false) {
    return [...new Set(Array.from(values || [], value => {
        const normalized = String(value).trim();
        return uppercase ? normalized.toUpperCase() : normalized;
    }).filter(Boolean))];
}

module.exports = ReportManager;
