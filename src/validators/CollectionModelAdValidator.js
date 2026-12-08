'use strict';

const CollectionDebuggerValidator = require('./CollectionDebuggerValidator');

function validate({ payload, config, ctx, rules, contentIdentity, page }) {
    if (!rules) throw new Error('Collection ad JSON expectations are missing');

    // Reuse the debugger schema for changing session/response/audience fields.
    CollectionDebuggerValidator.validate({ payload, config, ctx,
        excludedDynamicFields: ['prmtvctx'],
        excludedArrayFields: ['ias-kw'] });
    for (const [field, expected] of Object.entries(rules.expectedPayload)) {
        ctx.assert(`expected_payload:${field}`, expected, payload[field], 'DEBUG_INFO');
    }
    for (const field of ['ctx_page_slug', 'cnt_copilotid']) {
        const value = payload[field];
        ctx.assert(`${field}_available`, true, typeof value === 'string' && value.trim().length > 0, 'CONTEXTUAL');
        if (contentIdentity) {
            ctx.assert(`content_identity:${field}`, contentIdentity[field], value, 'CONTEXTUAL');
        }
    }
    const sizes = payload.requestedAdSizes;
    const allowedSets = rules.allowedRequestedAdSizeSets || [rules.requestedAdSizes];
    const normalize = values => JSON.stringify([...values].sort());
    const actual = Array.isArray(sizes) ? normalize(sizes) : sizes;
    const allowed = allowedSets.map(normalize);
    // Report the exact matching alternative on PASS and all accepted sets on FAIL.
    ctx.assert('expected_payload:requestedAdSizes',
        allowed.includes(actual) ? actual : `one of ${JSON.stringify(allowedSets.map(values => [...values].sort()))}`,
        actual, 'RENDERING');
    ctx.assert('loaded_ad_size_requested', true,
        Array.isArray(sizes) && sizes.includes(payload.loadedAdSize), 'RENDERING');
    const instance = String(payload.ctx_slot_instance ?? '');
    if (/^\d+$/.test(instance)) {
        const type = rules.expectedPayload.ctx_slot_type;
        ctx.assert('slot_index_consistency', `${type}_${instance}`, payload.ctx_slot_name, 'CONTEXTUAL');
        ctx.assert('slot_name_index_consistency', `${type}_${Number(instance) + 1}`, payload.slot_name, 'CONTEXTUAL');
        ctx.assert('pos_index_consistency', String(Number(instance) + 1), String(payload.pos_instance), 'CONTEXTUAL');
    }
    ctx.assert('slot_name_format', true,
        typeof payload.slot_name === 'string' &&
        new RegExp(`^${rules.expectedPayload.ctx_slot_type}_\\d+$`).test(payload.slot_name), 'CONTEXTUAL');
}

module.exports = { validate };
