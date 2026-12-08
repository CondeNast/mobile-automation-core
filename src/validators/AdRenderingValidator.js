'use strict';

/**
 * Validates GAM ad rendering fields.
 *
 *   requestedAdSizes — all sizes in payload must match config.selectors.expectedAdSizes
 *
 * The field comes from request.requestedAdSizes in the iOS nested JSON payload.
 * It is absent when the debug payload does not expose nested JSON arrays.
 *
 * @param {object} opts
 * @param {object} opts.payload  - flat map from adReader (requestedAdSizes is an array)
 * @param {object} opts.config   - merged TemplateRegistry config
 * @param {import('../reporting/AssertionContext')} opts.ctx
 */
function validate({ payload, config, ctx }) {
    const sel              = config.selectors || {};
    const expectedSizes    = sel.expectedAdSizes;
    const requestedSizes   = payload.requestedAdSizes;

    // expectedAdSizes is the platform's allowed-size list. Individual placements
    // may request only a subset (for example, a footer banner), but must never
    // request a size outside that list.
    if (!Array.isArray(expectedSizes)) {
        // No config for this platform yet — skip
        ctx.skip('requested_ad_sizes', 'configured list', 'RENDERING');
    } else if (!Array.isArray(requestedSizes)) {
        // Not available (Android) — skip rather than fail
        ctx.skip('requested_ad_sizes', expectedSizes.join('|'), 'RENDERING');
    } else {
        const expectedSet = new Set(expectedSizes);
        const allRequestedAllowed = requestedSizes.length > 0 &&
            requestedSizes.every(size => expectedSet.has(size));
        ctx.assert('requested_ad_sizes', true, allRequestedAllowed, 'RENDERING');
    }

}

module.exports = { validate };
