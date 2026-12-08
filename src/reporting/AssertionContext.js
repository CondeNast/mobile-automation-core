'use strict';

/**
 * Per-ad assertion recorder.
 *
 * Records every individual GAM check with its expected value, actual value,
 * and outcome. Provides a correct three-state pass() determination:
 *   - FAILED present                  → false
 *   - mandatory assertion is SKIPPED  → false (data was missing; cannot confirm)
 *   - all mandatory assertions PASSED → true
 */

const MANDATORY = new Set(['slot_presence', 'slot_type', 'slot_name_contains']);

class AssertionContext {
    /**
     * @param {string} adId         - canonical slot name, e.g. "mid_content_-1"
     * @param {string} runId        - unique run identifier from RunContext
     * @param {string} displayName  - human label, e.g. "Ad 1" or "Ad 2 (RUNWAY)"
     */
    constructor(adId, runId, displayName = '') {
        this.adId = adId;
        this.runId = runId;
        this.displayName = displayName || adId;
        this.startedAt = Date.now();
        this.assertions = [];
    }

    /**
     * Record one assertion.
     *
     * @param {string} name      - assertion identifier, e.g. "slot_type"
     * @param {*}      expected  - expected value
     * @param {*}      actual    - actual value extracted from GAM payload
     * @param {string} category - short grouping label, e.g. "GAM_FIELD"
     * @returns {boolean} true if this assertion passed
     */
    assert(name, expected, actual, category = 'GAM_FIELD') {
        const status = actual === expected ? 'PASSED' : 'FAILED';
        this.assertions.push({ name, expected, actual, status, category });
        return status === 'PASSED';
    }

    /**
     * Record a skipped assertion (field was absent in the GAM payload).
     *
     * @param {string} name
     * @param {*}      expected
     * @param {string} category
     */
    skip(name, expected, category = 'GAM_FIELD') {
        this.assertions.push({ name, expected, actual: null, status: 'SKIPPED', category });
    }

    /**
     * Determine overall pass/fail for this ad's assertion set.
     *
     * Three-state logic:
     *   1. Any FAILED assertion                   → false
     *   2. A mandatory assertion is SKIPPED       → false (can't confirm correctness)
     *   3. All mandatory assertions PASSED        → true
     */
    passed() {
        if (this.assertions.some(a => a.status === 'FAILED')) return false;
        if (this.assertions.some(a => MANDATORY.has(a.name) && a.status === 'SKIPPED')) return false;
        return this.assertions.some(a => MANDATORY.has(a.name) && a.status === 'PASSED');
    }

    /** Return failure message strings for backward-compat with existing code. */
    failures() {
        return this.assertions
            .filter(a => a.status === 'FAILED')
            .map(a => `${a.name}: expected=${String(a.expected)} actual=${String(a.actual)}`);
    }

    /** Serialise for JSON output — grouped by category, assertion name as key. */
    toJSON() {
        const counts = { total: 0, passed: 0, failed: 0, skipped: 0 };
        const grouped = {};
        const failures = [];

        for (const a of this.assertions) {
            counts.total++;
            if (a.status === 'PASSED')       counts.passed++;
            else if (a.status === 'FAILED')  counts.failed++;
            else if (a.status === 'SKIPPED') counts.skipped++;

            if (!grouped[a.category]) grouped[a.category] = {};
            grouped[a.category][a.name] = { expected: a.expected, actual: a.actual, status: a.status };

            if (a.status === 'FAILED') {
                failures.push({ category: a.category, name: a.name, expected: a.expected, actual: a.actual });
            }
        }

        return {
            adId:        this.adId,
            displayName: this.displayName,
            status:      this.passed() ? 'PASSED' : 'FAILED',
            summary:     counts,
            failures,
            assertions:  grouped,
        };
    }
}

module.exports = AssertionContext;
