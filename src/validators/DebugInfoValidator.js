'use strict';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates the top-level GAM debug info fields:
 *   A) adUnitId (exact match against config.selectors.adUnitPath)
 *   A) ctx_cns_version (exact match against config.expectedCnsVersion)
 *   C) correlator (UUID format)
 *   C) creative_id / line_item_id / responseId (presence when ad filled)
 *
 * Skips gracefully when fields are absent — Android _parsePageSource does not
 * expose adUnitId, correlator, or response fields.
 *
 * @param {object} opts
 * @param {object} opts.payload  - flat key→value map from adReader
 * @param {object} opts.config   - merged TemplateRegistry config
 * @param {import('../reporting/AssertionContext')} opts.ctx
 */
function validate({ payload, config, ctx }) {
    const sel = config.selectors || {};

    // ── Category A: adUnitId exact match ───────────────────────────────────────
    if (sel.adUnitPath) {
        payload.adUnitId != null
            ? ctx.assert('adUnitId', sel.adUnitPath, payload.adUnitId, 'DEBUG_INFO')
            : ctx.skip('adUnitId', sel.adUnitPath, 'DEBUG_INFO');
    }

    // ── Category A: SDK / CNS version ─────────────────────────────────────────
    if (config.expectedCnsVersion) {
        payload.ctx_cns_version != null
            ? ctx.assert('ctx_cns_version', config.expectedCnsVersion, payload.ctx_cns_version, 'DEBUG_INFO')
            : ctx.skip('ctx_cns_version', config.expectedCnsVersion, 'DEBUG_INFO');
    }

    // ── Category C: correlator UUID format ────────────────────────────────────
    if (payload.correlator != null) {
        ctx.assert('correlator_uuid', true, UUID_RE.test(String(payload.correlator)), 'DEBUG_INFO');
    }

    // ── Category C: response fields present when ad filled ────────────────────
    if (payload.creative_id != null) {
        ctx.assert('creative_id_present', true, String(payload.creative_id).length > 0, 'DEBUG_INFO');
    }
    if (payload.line_item_id != null) {
        ctx.assert('line_item_id_present', true, String(payload.line_item_id).length > 0, 'DEBUG_INFO');
    }
    if (payload.responseId != null) {
        ctx.assert('responseId_present', true, String(payload.responseId).length > 0, 'DEBUG_INFO');
    }
}

module.exports = { validate };
