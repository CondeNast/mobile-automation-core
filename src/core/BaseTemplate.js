'use strict';

const ExecutionLogger = require('../reporting/ExecutionLogger');
const { CATEGORIES } = ExecutionLogger;

/**
 * Every template gets one page visit and must validate both dimensions on that visit.
 * Subclasses implement validateAppFunctionality() and validateAdFunctionality().
 * The run() contract guarantees both always execute — neither can be skipped.
 *
 * @param {object} config  - Merged component config from TemplateRegistry (component facts + selectors)
 * @param {object} adapters
 * @param {object} adapters.gestures  - Platform gesture adapter (IOSGestures / AndroidGestures)
 * @param {object} adapters.adReader  - Platform ad-reading adapter (IOSAdReader / AndroidAdReader)
 * @param {ExecutionLogger} [adapters.logger] - Shared diagnostic logger; created here if not provided
 */
class BaseTemplate {
    constructor(config, adapters) {
        if (new.target === BaseTemplate) {
            throw new Error('BaseTemplate is abstract — extend it with a concrete template class');
        }
        this.config   = config;
        this.gestures = adapters.gestures;
        this.adReader = adapters.adReader;
        this.logger   = adapters.logger || new ExecutionLogger({
            platform:  config.platform  || 'unknown',
            component: config.componentKey || this.constructor.name,
            specFile:  config.specFile  || '',
            device:    config.device    || '',
        });
        // Give the ad reader access to the same logger instance so its steps
        // appear in the same event stream and failure block.
        if (this.adReader && !this.adReader.logger) {
            this.adReader.logger = this.logger;
        }
    }

    /**
     * Entry point called by ads-runner.spec.js.
     * Order: navigate → app check → ad check. All three run on every visit.
     */
    async run() {
        await this.logger.runStep(
            { stage: 'NAVIGATE', category: CATEGORIES.NAVIGATION },
            () => this.navigate(),
        );
        await this.logger.runStep(
            { stage: 'VALIDATE_APP_FUNCTIONALITY', category: CATEGORIES.VALIDATION },
            () => this.validateAppFunctionality(),
        );
        await this.logger.runStep(
            { stage: 'VALIDATE_AD_FUNCTIONALITY', category: CATEGORIES.VALIDATION },
            () => this.validateAdFunctionality(),
        );
    }

    /**
     * Navigate to the component's screen from wherever the app currently is.
     * Default is a no-op — override in templates that need to tap into a
     * specific tab, open a content item, or deep-link to a screen.
     * (Home Feed doesn't override this because beforeAll already lands there.)
     */
    async navigate() {}

    /**
     * Assert that the screen renders correctly as an app feature
     * (navigation, content visible, no crash, expected UI elements present).
     * Must be implemented by every concrete template.
     */
    async validateAppFunctionality() {
        throw new Error(`${this.constructor.name} must implement validateAppFunctionality()`);
    }

    /**
     * Assert that the correct ad slots rendered with the right GAM targeting payload.
     * Must be implemented by every concrete template.
     * NoAdPanelTemplate implements this as a negative assertion (no slots expected).
     */
    async validateAdFunctionality() {
        throw new Error(`${this.constructor.name} must implement validateAdFunctionality()`);
    }

    /**
     * Logs a single ad slot's expected vs actual GAM payload values.
     * Shared by ListingPanelTemplate and DetailPanelTemplate.
     * @param {string} slotName
     * @param {object} payload   - flat key→value map from adReader
     * @param {object} expected  - map of field→expectedValue (null/undefined entries skipped)
     */
    _logSlot(slotName, payload, expected = {}) {
        const bar = '─'.repeat(Math.max(4, 52 - slotName.length));
        console.log(`\n  ── ${slotName} ${bar}`);

        for (const [field, expVal] of Object.entries(expected)) {
            if (expVal === null || expVal === undefined) continue;
            const actual = payload[field];
            const expStr = String(expVal);
            const indexPlaceholder = expStr.endsWith('<index>');
            const indexPrefix = indexPlaceholder
                ? expStr.slice(0, -'<index>'.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                : '';
            const ok = actual !== undefined && actual !== null
                && (expStr.startsWith('(contains)')
                    ? String(actual).includes(expStr.replace('(contains) ', ''))
                    : indexPlaceholder
                        ? new RegExp(`^${indexPrefix}-?\\d+$`).test(String(actual))
                        : String(actual) === expStr);
            const marker = ok ? '✓' : '✗';
            const expectNote = ok ? '' : `  (expected: ${expStr})`;
            console.log(`    ${marker}    ${field.padEnd(20)}: ${actual ?? '(missing)'}${expectNote}`);
        }

        console.log(`  ${'─'.repeat(56)}`);
    }
}

module.exports = BaseTemplate;
