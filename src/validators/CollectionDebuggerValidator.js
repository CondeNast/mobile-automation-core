'use strict';

const dynamicFields = new Set([
    'loadedAdSize', 'mediationAdapterClassName', 'creative_id', 'line_item_id',
    'responseId', 'publisherProvidedId', 'prmtvctx', 'nonPersonalizedAds',
]);
const isDynamicField = field => dynamicFields.has(field);
const hasValue = value => value != null && (
    typeof value === 'string' ? value.trim().length > 0
        : typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
);

function validateDynamicFields({ payload, config, ctx, excludedFields = [] }) {
    for (const field of dynamicFields) {
        if (excludedFields.includes(field)) continue;
        if (field === 'prmtvctx' && !config.selectors.requirePermutiveContext && payload[field] == null) continue;
        ctx.assert(`${field}_available`, true, hasValue(payload[field]),
            field === 'prmtvctx' ? 'PERMUTIVE' : 'DEBUG_INFO');
    }
}

// Validate the debugger schema separately from collection-specific expected values.
// Audience IDs, timestamps, response IDs and experiment assignments change per request.
function validate({ payload, config, ctx, slotName, excludedDynamicFields = [], excludedArrayFields = [] }) {
    const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
    for (const field of [
        'adUnitId', 'ao_test', 'bidType', 'cnt_platform', 'content_type', 'ctx_cns_version',
        'ctx_page_channel', 'ctx_page_slug', 'ctx_slot_name', 'ctx_slot_type', 'ctx_template',
        'env_device_type', 'permutive', 'pos', 'prmtvsid', 'prmtvvid', 'prmtvwid', 'puid',
        'correlator',
    ]) {
        ctx.assert(`${field}_available`, true, nonEmpty(payload[field]), 'DEBUG_INFO');
    }
    validateDynamicFields({ payload, config, ctx, excludedFields: excludedDynamicFields });
    for (const field of ['ctx_slot_instance', 'ctx_slot_rn', 'pos_instance', 'usr_pvc_bs']) {
        const value = payload[field];
        const format = field === 'ctx_slot_instance' ? /^-?\d+$/ : /^\d+$/;
        ctx.assert(`${field}_integer`, true,
            value != null && format.test(String(value)), 'CONTEXTUAL');
    }
    for (const field of ['requestedAdSizes', 'ias-kw', 'buckets', 'experiments']) {
        if (excludedArrayFields.includes(field)) continue;
        const value = payload[field];
        ctx.assert(`${field}_array`, true,
            Array.isArray(value) && value.length > 0 && value.every(nonEmpty), 'DEBUG_INFO');
    }
    ctx.assert('ptime_iso_timestamp', true,
        typeof payload.ptime === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(payload.ptime)
        && Number.isFinite(Date.parse(payload.ptime)), 'PERMUTIVE');
    ctx.assert('ao_test', config.navigation.adDebugAoTestValue, payload.ao_test, 'CONTEXTUAL');
    ctx.assert('debug_copy_action', true, payload._copyClicked === true, 'DEBUG_INFO');
}

module.exports = { validate, isDynamicField, validateDynamicFields };
