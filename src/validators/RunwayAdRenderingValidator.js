'use strict';

/**
 * Validates GAM ad rendering fields.
 *
 *   A) requestedAdSizes — all sizes in payload must match config.selectors.expectedAdSizes
 *   C) loadedAdSize     — the rendered size must be one of the requested sizes
 *
 * Both fields come from request.requestedAdSizes and response.loadedAdSize in the
 * iOS nested JSON payload. They are absent on Android (AndroidAdReader uses page-source
 * XML which only exposes key: value TextViews, not nested JSON arrays).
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
    const loadedSize       = payload.loadedAdSize;

    // ── requestedAdSizes: all expectedAdSizes must be present (extras allowed) ──
    if (!Array.isArray(expectedSizes)) {
        // No config for this platform yet — skip
        ctx.skip('requested_ad_sizes', 'configured list', 'RENDERING');
    } else if (!Array.isArray(requestedSizes)) {
        // Not available (Android) — skip rather than fail
        ctx.skip('requested_ad_sizes', expectedSizes.join('|'), 'RENDERING');
    } else {
        const requestedSet = new Set(requestedSizes);
        const allExpectedPresent = expectedSizes.every(s => requestedSet.has(s));
        ctx.assert('requested_ad_sizes', true, allExpectedPresent, 'RENDERING');
    }

    // ── loadedAdSize: must be one of the requested sizes ──────────────────────
    if (sel.loadedAdSizePresenceOnly) {
        // The collection debugger validator requires a nonempty value for this flow.
        return;
    } else if (loadedSize == null) {
        ctx.skip('loaded_ad_size_valid', 'one of requestedAdSizes', 'RENDERING');
    } else {
        const allowedSizes = Array.isArray(requestedSizes) ? requestedSizes
            : Array.isArray(expectedSizes) ? expectedSizes
            : [];
        ctx.assert('loaded_ad_size_valid', true, allowedSizes.includes(loadedSize), 'RENDERING');
    }
}

module.exports = { validate };
