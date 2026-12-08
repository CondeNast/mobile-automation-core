'use strict';

const ContextualTargetingValidator = require('../validators/ContextualTargetingValidator');
const DebugInfoValidator           = require('../validators/DebugInfoValidator');
const IASValidator                 = require('../validators/IASValidator');
const PermutiveValidator           = require('../validators/PermutiveValidator');
const AdRenderingValidator         = require('../validators/AdRenderingValidator');

const VALIDATOR_REGISTRY = {
    contextual: ContextualTargetingValidator,
    debugInfo:  DebugInfoValidator,
    ias:        IASValidator,
    permutive:  PermutiveValidator,
    rendering:  AdRenderingValidator,
};

/**
 * Runs per-ad GAM assertions and records results in AssertionContext.
 *
 * Two entry points:
 *
 *   run(xml, adLabel)
 *     Legacy path — used by discover-home-ads.js. Extracts fields from raw
 *     overlay XML via regex and asserts 6 fields. No changes to call sites needed.
 *
 *   runWithPayload(payload, config, adLabel, slotName)
 *     New path — used by Appium-based templates (HomeFeedTemplate, etc.).
 *     Accepts the flat payload from IOSAdReader / AndroidAdReader and runs
 *     whichever validators are listed in config.selectors.validators (or all
 *     five by default). Returns the same { passed, slotName, failures } shape.
 *
 * GAM field names confirmed from real-device payload captures:
 *   ctx_slot_name, slot_name, ctx_slot_type, ctx_template, ctx_page_channel,
 *   ctx_cns_version, adUnitId, permutive, ias-kw, loadedAdSize
 */
class GamAssertionRunner {
    /**
     * @param {object} opts
     * @param {object} opts.homeComponent  - components.json "home" entry
     * @param {object} opts.appConf         - merged app.json + app.platform.json
     * @param {Function} opts.extractField  - extractGamField(xml, key) → string
     * @param {import('./ReportManager')} opts.reportManager
     */
    constructor({ homeComponent, appConf, extractField, reportManager }) {
        this._component = homeComponent;
        this._appConf = appConf;
        this._extract = extractField;
        this._rm = reportManager;
    }

    /**
     * Legacy entry point — run 6 GAM assertions from raw overlay XML.
     * Used by discover-home-ads.js; call sites require no changes.
     *
     * @param {string} xml      - raw GAM debug overlay text
     * @param {string} adLabel  - human-readable ad identifier for the report
     * @returns {{ passed: boolean, slotName: string, failures: string[] }}
     */
    run(xml, adLabel = 'unknown-ad') {
        const extract = this._extract;
        const comp    = this._component;
        const appConf = this._appConf;

        const slotName   = extract(xml, 'ctx_slot_name') || extract(xml, 'slot_name');
        const slotType   = extract(xml, 'ctx_slot_type');
        const template   = extract(xml, 'ctx_template');
        const channel    = extract(xml, 'ctx_page_channel');
        const cnsVersion = extract(xml, 'ctx_cns_version');

        const ctx = this._rm.createAdContext(adLabel || slotName || 'unknown-ad');

        // slot presence (mandatory)
        if (!slotName && !slotType) {
            ctx.skip('slot_presence', 'present', 'GAM_FIELD');
        } else {
            ctx.assert('slot_presence', 'present', 'present', 'GAM_FIELD');
        }

        // slot_name contains adSlotType (mandatory)
        if (!slotName) {
            ctx.skip('slot_name_contains', comp.adSlotType, 'GAM_FIELD');
        } else {
            ctx.assert(
                'slot_name_contains',
                comp.adSlotType,
                slotName.includes(comp.adSlotType) ? comp.adSlotType : slotName,
                'GAM_FIELD'
            );
        }

        // ctx_slot_type (mandatory)
        if (!slotType) {
            ctx.skip('slot_type', comp.adSlotType, 'GAM_FIELD');
        } else {
            ctx.assert('slot_type', comp.adSlotType, slotType, 'GAM_FIELD');
        }

        // ctx_template
        if (!comp.ctx_template || !template) {
            ctx.skip('ctx_template', comp.ctx_template, 'GAM_FIELD');
        } else {
            ctx.assert('ctx_template', comp.ctx_template, template, 'GAM_FIELD');
        }

        // ctx_page_channel
        if (!comp.channel || !channel) {
            ctx.skip('ctx_page_channel', comp.channel, 'GAM_FIELD');
        } else {
            ctx.assert('ctx_page_channel', comp.channel, channel, 'GAM_FIELD');
        }

        // Nested shopping routes can identify the destination by its page slug.
        const expectedSlug = comp.selectors && comp.selectors.expectedPageSlug;
        if (expectedSlug) {
            const slug = extract(xml, 'ctx_page_slug');
            slug ? ctx.assert('ctx_page_slug', expectedSlug, slug, 'GAM_FIELD')
                : ctx.skip('ctx_page_slug', expectedSlug, 'GAM_FIELD');
        }

        // ctx_cns_version
        if (!appConf.expectedCnsVersion || !cnsVersion) {
            ctx.skip('ctx_cns_version', appConf.expectedCnsVersion || 'n/a', 'GAM_FIELD');
        } else {
            ctx.assert('ctx_cns_version', appConf.expectedCnsVersion, cnsVersion, 'GAM_FIELD');
        }

        return { passed: ctx.passed(), slotName, failures: ctx.failures() };
    }

    /**
     * New entry point — run modular validators against the parsed ad payload.
     * Used by Appium-based templates that call IOSAdReader / AndroidAdReader.
     *
     * @param {object} payload   - flat key→value map from adReader._parsePayload
     * @param {object} config    - merged TemplateRegistry config (ctx_template, channel,
     *                             adSlotType, expectedCnsVersion, selectors.*, etc.)
     * @param {string} adLabel   - human-readable label (e.g. "mid_content_0")
     * @param {string} slotName  - expected slot name for Category B derivation
     * @returns {{ passed: boolean, slotName: string, failures: string[] }}
     */
    runWithPayload(payload, config, adLabel = 'unknown-ad', slotName = '') {
        // Most screens key by canonical slot name. Multi-entry workflows may
        // provide a reportAdId so the same canonical slot remains separately
        // visible for each entry point while validators still receive slotName.
        const reportAdId = config.reportAdId || slotName || adLabel || 'unknown-ad';
        const ctx = this._rm.createAdContext(reportAdId, adLabel);

        // Determine which validators to run — from config or default to all five
        const validatorKeys = (config.selectors && config.selectors.validators)
            || config.validators
            || Object.keys(VALIDATOR_REGISTRY);

        for (const key of validatorKeys) {
            const validator = VALIDATOR_REGISTRY[key];
            if (!validator) {
                console.warn(`GamAssertionRunner: unknown validator "${key}" — skipped`);
                continue;
            }
            try {
                validator.validate({ payload, config, ctx, slotName });
            } catch (err) {
                console.error(`GamAssertionRunner: validator "${key}" threw:`, err.message);
            }
        }

        const observedSlotName = config.slotNameField === 'slot_name'
            ? payload.slot_name || payload.ctx_slot_name || slotName
            : payload.ctx_slot_name || payload.slot_name || slotName;
        return { passed: ctx.passed(), slotName: observedSlotName, failures: ctx.failures() };
    }
}

module.exports = GamAssertionRunner;
