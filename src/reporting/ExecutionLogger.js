'use strict';

/**
 * Framework-wide structured diagnostic logger.
 *
 * Every layer emits events via stepStart / stepPass / stepFail.
 * runStep() wraps an async action and records timing + outcome automatically.
 *
 * Usage (inject from BaseTemplate / ReportManager):
 *   const logger = new ExecutionLogger({ platform, component, specFile });
 *   await logger.runStep({ stage: 'OPEN_AD_DEBUG', slot: 'mid_content_1' }, async () => { ... });
 *   logger.printSummary();
 */

const CATEGORIES = Object.freeze({
    SETUP:        'SETUP',
    NAVIGATION:   'NAVIGATION',
    LOCATOR:      'LOCATOR',
    INTERACTION:  'INTERACTION',
    TIMEOUT:      'TIMEOUT',
    AD_DEBUG:     'AD_DEBUG',
    PAYLOAD:      'PAYLOAD',
    VALIDATION:   'VALIDATION',
    COVERAGE:     'COVERAGE',
    CLEANUP:      'CLEANUP',
    UNKNOWN:      'UNKNOWN',
});

class ExecutionLogger {
    /**
     * @param {object} opts
     * @param {string} opts.platform   - 'ios' | 'android'
     * @param {string} opts.component  - e.g. 'home_watch'
     * @param {string} [opts.specFile] - e.g. 'home-watch.spec.js'
     * @param {string} [opts.device]
     */
    constructor({ platform = 'unknown', component = 'unknown', specFile = '', device = '' } = {}) {
        this.platform  = platform;
        this.component = component;
        this.specFile  = specFile;
        this.device    = device;
        this._steps    = [];
        this._active   = null; // currently open step
    }

    // ─── emit ────────────────────────────────────────────────────────────────

    stepStart({ stage, slot = '', category = CATEGORIES.UNKNOWN, attempt = 1 } = {}) {
        const step = {
            stage,
            slot,
            category,
            attempt,
            status:    'RUNNING',
            startedAt: Date.now(),
            endedAt:   null,
            duration:  null,
            reason:    null,
            details:   null,
            error:     null,
            screenshot: null,
        };
        this._steps.push(step);
        this._active = step;
        return step;
    }

    stepPass(step, { details = null } = {}) {
        return this._close(step, 'PASS', { details });
    }

    stepFail(step, { reason = 'Unknown failure', details = null, error = null, screenshot = null, category } = {}) {
        return this._close(step, 'FAIL', { reason, details, error, screenshot, category });
    }

    // ─── runStep wrapper ─────────────────────────────────────────────────────

    /**
     * Wraps an async fn. Records timing and outcome automatically.
     * Re-throws on failure so calling code still handles errors normally.
     *
     * @param {object} opts - stepStart options (stage, slot, category, attempt)
     * @param {Function} fn - async () => result
     * @returns {*} the fn return value on success
     */
    async runStep(opts, fn) {
        const step = this.stepStart(opts);
        try {
            const result = await fn();
            this.stepPass(step);
            return result;
        } catch (err) {
            const category = opts.category || _inferCategory(err);
            this.stepFail(step, {
                reason:   err.message || String(err),
                error:    err,
                category,
            });
            throw err;
        }
    }

    // ─── accessors ───────────────────────────────────────────────────────────

    get steps() { return this._steps; }

    get failures() {
        return this._steps.filter(s => s.status === 'FAIL');
    }

    // ─── output ──────────────────────────────────────────────────────────────

    /**
     * Returns a plain object safe to serialize in Allure / JSON attachments.
     */
    toJSON() {
        return {
            platform:  this.platform,
            component: this.component,
            specFile:  this.specFile,
            device:    this.device,
            steps:     this._steps.map(s => ({
                ...s,
                error: s.error
                    ? { name: s.error.name, message: s.error.message, stack: s.error.stack }
                    : null,
            })),
        };
    }

    /**
     * Short human-readable failure lines for each failed step.
     * ConsoleWriter calls this; templates should not format output themselves.
     * @returns {string[]}
     */
    failureLines() {
        return this.failures.map(s => {
            const tag      = `[vogue/${this.platform}][${this.component}]${s.slot ? `[${s.slot}]` : ''}`;
            const specPart = this.specFile ? ` ${this.specFile}` : '';
            const durSec   = s.duration != null ? s.duration / 1000 : null;
            const durLabel = durSec == null ? '—'
                : durSec < 0.5  ? `${durSec.toFixed(1)}s  ← instant fail (element never appeared)`
                : durSec >= 10  ? `${durSec.toFixed(1)}s  ← timeout`
                :                 `${durSec.toFixed(1)}s`;
            const attempt  = s.attempt > 1 ? `  Attempts: ${s.attempt}` : '';
            const shot     = s.screenshot ? `  Screenshot: ${s.screenshot}` : '';
            const detail   = s.details ? `  Details:  ${JSON.stringify(s.details)}` : '';
            return [
                `✗ ${tag}${specPart}`,
                `  Stage:    ${s.stage}`,
                `  Category: ${s.category}`,
                `  Reason:   ${s.reason}`,
                attempt,
                `  Duration: ${durLabel}`,
                shot,
                detail,
            ].filter(Boolean).join('\n');
        });
    }

    // ─── private ─────────────────────────────────────────────────────────────

    _close(step, status, { reason, details, error, screenshot, category } = {}) {
        step.endedAt  = Date.now();
        step.duration = step.endedAt - step.startedAt;
        step.status   = status;
        if (reason    !== undefined) step.reason     = reason;
        if (details   !== undefined) step.details    = details;
        if (error     !== undefined) step.error      = error;
        if (screenshot!== undefined) step.screenshot = screenshot;
        if (category  !== undefined) step.category   = category;
        if (this._active === step)   this._active    = null;
        return step;
    }
}

function _inferCategory(err) {
    const msg = (err && err.message) ? err.message.toLowerCase() : '';
    if (msg.includes('timeout') || msg.includes('timed out')) return CATEGORIES.TIMEOUT;
    if (msg.includes('no element') || msg.includes('locator') || msg.includes('selector')) return CATEGORIES.LOCATOR;
    if (msg.includes('navigation') || msg.includes('navigate'))  return CATEGORIES.NAVIGATION;
    if (msg.includes('payload') || msg.includes('parse'))        return CATEGORIES.PAYLOAD;
    if (msg.includes('validation') || msg.includes('assert'))    return CATEGORIES.VALIDATION;
    return CATEGORIES.UNKNOWN;
}

ExecutionLogger.CATEGORIES = CATEGORIES;
module.exports = ExecutionLogger;
