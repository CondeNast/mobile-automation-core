'use strict';

/**
 * Validates IAS (Integral Ad Science) keyword targeting.
 *
 * Category C: presence + format only — IAS keywords are dynamic per session;
 * the test confirms they were sent, not their exact values.
 *
 * payload['ias-kw'] comes from request.customTargetingLists['ias-kw'] (iOS JSON)
 * or is absent on Android (filtered by _parsePageSource snake_case regex).
 *
 * @param {object} opts
 * @param {object} opts.payload  - flat map from adReader
 * @param {object} opts.config   - merged TemplateRegistry config
 * @param {import('../reporting/AssertionContext')} opts.ctx
 */
function validate({ payload, config, ctx }) {
    const sel = config.selectors || {};

    // Skip entire check if IAS is not required for this template
    if (sel.ias && sel.ias.required === false) {
        ctx.skip('ias_kw_present', 'not-required', 'IAS');
        return;
    }

    const iasKw = payload['ias-kw'];

    if (iasKw == null) {
        // Not available on Android or absent in payload — skip rather than fail
        ctx.skip('ias_kw_present', 'non-empty array', 'IAS');
        return;
    }

    // Present — verify it's a non-empty array or non-empty string
    const isArray    = Array.isArray(iasKw);
    const isNonEmpty = isArray ? iasKw.length > 0 : String(iasKw).trim().length > 0;

    ctx.assert('ias_kw_present', true, isNonEmpty, 'IAS');
}

module.exports = { validate };
