'use strict';

const CollectionDebuggerValidator = require('./CollectionDebuggerValidator');

function validate({ payload, config, ctx, contentIdentity }) {
    const rules = config.galleryAdValidation;
    CollectionDebuggerValidator.validate({ payload, config, ctx,
        excludedDynamicFields: ['prmtvctx'], excludedArrayFields: ['ias-kw'] });
    for (const [field, expected] of Object.entries(rules.expectedPayload)) {
        ctx.assert(`expected_payload:${field}`, expected, payload[field], 'DEBUG_INFO');
    }
    ctx.assert('gallery_ad_unit', true, typeof payload.adUnitId === 'string' &&
        new RegExp(rules.adUnitIdPattern).test(payload.adUnitId), 'CONTEXTUAL');
    ctx.assert('loaded_ad_size_requested', true, Array.isArray(payload.requestedAdSizes) &&
        payload.requestedAdSizes.includes(payload.loadedAdSize), 'RENDERING');
    if (rules.allowedRequestedAdSizeSets) {
        const normalize = sizes => JSON.stringify([...sizes].sort());
        const actual = Array.isArray(payload.requestedAdSizes) ? normalize(payload.requestedAdSizes) : payload.requestedAdSizes;
        const allowed = rules.allowedRequestedAdSizeSets.map(normalize);
        ctx.assert('expected_payload:requestedAdSizes', allowed.includes(actual) ? actual :
            `one of ${JSON.stringify(rules.allowedRequestedAdSizeSets)}`, actual, 'RENDERING');
    }
    for (const field of rules.requiredArrayFields || []) {
        const values = payload[field];
        ctx.assert(`${field}_array`, true, Array.isArray(values) && values.length > 0 &&
            values.every(value => typeof value === 'string' && value.trim().length > 0), 'DEBUG_INFO');
    }
    const instance = String(payload.ctx_slot_instance ?? '');
    if (/^\d+$/.test(instance)) {
        ctx.assert('slot_index_consistency', `${payload.ctx_slot_type}_${instance}`, payload.ctx_slot_name, 'CONTEXTUAL');
        ctx.assert('slot_name_index_consistency', `${payload.ctx_slot_type}_${Number(instance) + 1}`, payload.slot_name, 'CONTEXTUAL');
        ctx.assert('pos_index_consistency', String(Number(instance) + 1), String(payload.pos_instance), 'CONTEXTUAL');
    }
    for (const field of ['ctx_page_slug', 'cnt_copilotid']) {
        ctx.assert(`${field}_available`, true, typeof payload[field] === 'string' && payload[field].trim().length > 0, 'CONTEXTUAL');
        if (contentIdentity) ctx.assert(`content_identity:${field}`, contentIdentity[field], payload[field], 'CONTEXTUAL');
    }
}

module.exports = { validate };
