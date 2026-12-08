'use strict';

// The newer debugger renders request/response fields instead of a JSON block.
// Normalize only values exposed inside its modal; do not infer missing fields.
function readFormattedAdPayload(tree) {
    const childrenOf = node => Object.entries(node || {}).filter(([key]) => key !== '$')
        .flatMap(([, value]) => Array.isArray(value) ? value : [value]).filter(value => value && typeof value === 'object');
    const findModal = node => {
        const children = childrenOf(node);
        if (children.some(child => child.$?.name === 'AD DEBUG INFO')) return node;
        for (const child of children) { const modal = findModal(child); if (modal) return modal; }
        return null;
    };
    const modal = findModal(tree);
    if (!modal) return {};
    const fields = [];
    const walk = node => {
        const attributes = node.$ || {};
        if (attributes.type === 'XCUIElementTypeOther' || attributes.type === 'XCUIElementTypeStaticText') {
            const text = attributes.value || attributes.label || attributes.name;
            if (typeof text === 'string') fields.push(text.trim());
        }
        childrenOf(node).forEach(walk);
    };
    walk(modal);
    const aliases = {
        'Keywords': 'keywords', 'Ad Unit ID': 'adUnitId', 'Publisher Provided ID': 'publisherProvidedId',
        'Non-Personalized': 'nonPersonalizedAds', 'Response ID': 'responseId',
        'Mediation Adapter': 'mediationAdapterClassName', 'Loaded Ad Size': 'loadedAdSize',
    };
    const arrays = new Set(['ias-kw', 'experiments', 'buckets', 'cnt_tags', 'keywords']);
    const payload = {};
    let readingSizes = false;
    for (const text of fields) {
        if (text === 'Requested Ad Sizes:') {
            payload.requestedAdSizes = [];
            readingSizes = true;
            continue;
        }
        if (readingSizes && /^\d+\s*x\s*\d+$/.test(text)) {
            payload.requestedAdSizes.push(text.replace(/\s/g, ''));
            continue;
        }
        readingSizes = false;
        const match = text.match(/^([^:]+):\s*([\s\S]*)$/);
        if (!match || !match[2].trim()) continue;
        const key = aliases[match[1]] || match[1];
        if (!aliases[match[1]] && !/^[A-Za-z0-9_-]+$/.test(key)) continue;
        const value = match[2].trim();
        if (arrays.has(key)) payload[key] = value === '[]' ? [] : value.split(',').map(item => item.trim());
        else if (key === 'nonPersonalizedAds') {
            if (value === 'true' || value === 'false') payload[key] = value === 'true';
        } else payload[key] = key === 'loadedAdSize' ? value.replace(/\s/g, '') : value;
    }
    return payload.adUnitId && payload.ctx_slot_type
        ? { ...payload, _payloadSource: 'formatted-accessibility' } : {};
}

module.exports = { readFormattedAdPayload };
