'use strict';

/**
 * Validates Permutive audience targeting fields.
 *
 * Checks that each Permutive field is present and contains a non-empty value.
 * No format validation (UUID, ISO 8601, etc.) — presence + value is sufficient.
 *
 *   permutive  — required: present and non-empty
 *   prmtvsid   — required when permutive present: present and non-empty
 *   prmtvwid   — required when permutive present: present and non-empty
 *   prmtvvid   — optional: if present, must be non-empty
 *   ptime      — optional: if present, must be non-empty
 *   puid       — optional: if present, must be non-empty
 *
 * @param {object} opts
 * @param {object} opts.payload  - flat map from adReader
 * @param {object} opts.config   - merged TemplateRegistry config
 * @param {import('../reporting/AssertionContext')} opts.ctx
 */
function validate({ payload, config, ctx }) {
    const sel = config.selectors || {};

    if (sel.permutive && sel.permutive.required === false) {
        ctx.skip('permutive_present', 'not-required', 'PERMUTIVE');
        return;
    }

    const hasValue = v => v != null && String(v).trim().length > 0;

    const hasPermutive = payload.permutive != null;

    // permutive — required: present and non-empty
    if (!hasPermutive) {
        ctx.skip('permutive_present', 'non-empty', 'PERMUTIVE');
    } else {
        ctx.assert('permutive_present', true, hasValue(payload.permutive), 'PERMUTIVE');
    }

    // prmtvsid — required when permutive present
    if (hasPermutive) {
        hasValue(payload.prmtvsid)
            ? ctx.assert('prmtvsid_present', true, true, 'PERMUTIVE')
            : ctx.skip('prmtvsid_present', 'non-empty', 'PERMUTIVE');
    }

    // prmtvwid — required when permutive present
    if (hasPermutive) {
        hasValue(payload.prmtvwid)
            ? ctx.assert('prmtvwid_present', true, true, 'PERMUTIVE')
            : ctx.skip('prmtvwid_present', 'non-empty', 'PERMUTIVE');
    }

    // prmtvvid — optional: if present, must be non-empty
    if (payload.prmtvvid != null) {
        ctx.assert('prmtvvid_present', true, hasValue(payload.prmtvvid), 'PERMUTIVE');
    }

    // ptime — optional: if present, must be non-empty
    if (payload.ptime != null) {
        ctx.assert('ptime_present', true, hasValue(payload.ptime), 'PERMUTIVE');
    }

    // puid — optional: if present, must be non-empty
    if (payload.puid != null) {
        ctx.assert('puid_present', true, hasValue(payload.puid), 'PERMUTIVE');
    }
}

module.exports = { validate };
