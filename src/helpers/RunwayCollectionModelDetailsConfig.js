'use strict';

const fs = require('fs');
const path = require('path');
const { loadRunwayCollectionConfig } = require('./RunwayCollectionConfig');

function loadRunwayCollectionModelDetailsConfig(
    platform,
    file = process.env.RUNWAY_COLLECTION_MODEL_DETAILS_CONFIG,
    options = {}
) {
    if (platform !== 'ios') throw new Error('Runway collection detail currently supports iOS only');
    const appName = options.appName || process.env.APP || 'vogue';
    const appRoot = path.resolve(options.appRoot || process.cwd());
    const filename = path.resolve(
        appRoot,
        file || `apps/${appName}/config/runway-collection-model-details.ios.json`
    );
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    for (const key of ['collectionBackSelector', 'modelImageSelector', 'collectionImageSelector', 'collectionTabSelector', 'detailsTabSelector', 'collectionSelectedSelector', 'detailsSelectedSelector']) {
        if (typeof settings[key] !== 'string' || !settings[key].trim()) {
            throw new Error(`Configure ${key} in ${filename} using a verified collection-page selector`);
        }
    }
    for (const key of ['collectionSearchSelector', 'brandSearchInputSelector', 'brandResultSelector', 'brandSearchBackSelector']) {
        if (typeof settings[key] !== 'string' || !settings[key].trim()) {
            throw new Error(`Configure ${key} for the Collections brand search`);
        }
    }
    if (!Array.isArray(settings.modelCandidates) || !settings.modelCandidates.length ||
        settings.modelCandidates.some(candidate => !candidate ||
            ['designer', 'season'].some(key => typeof candidate[key] !== 'string' || !candidate[key].trim()))) {
        throw new Error('Configure modelCandidates with nonempty designer and season values');
    }
    if (settings.collectionPagePresenceSelector != null &&
        (typeof settings.collectionPagePresenceSelector !== 'string' || !settings.collectionPagePresenceSelector.trim())) {
        throw new Error('collectionPagePresenceSelector must be a nonempty selector or null for automatic title verification');
    }
    for (const key of ['maxPlacementScrolls', 'maxPlacementInspections']) {
        if (!Number.isInteger(settings[key]) || settings[key] < 1) throw new Error(`${key} must be a positive integer`);
    }
    for (const [key, fallback] of [['seasonSearchWaitMs', 20000], ['seasonScrollWaitMs', 3000]]) {
        settings[key] ??= fallback;
        if (!Number.isInteger(settings[key]) || settings[key] < 1) throw new Error(`${key} must be a positive integer`);
    }
    const loadValidation = (filesKey, type) => {
        const file = settings[filesKey]?.[type];
        if (typeof file !== 'string' || !file.trim()) {
            throw new Error(`Configure ${filesKey}.${type} for ad JSON validation`);
        }
        const validationFile = path.resolve(path.dirname(filename), file);
        const rules = JSON.parse(fs.readFileSync(validationFile, 'utf8'));
        const expected = rules.expectedPayload;
        for (const field of ['adUnitId', 'content_type', 'ctx_page_channel', 'ctx_template', 'ctx_cns_version', 'pos', 'ctx_slot_type', 'cnt_platform', 'env_device_type', 'ao_test', 'bidType']) {
            if (typeof expected?.[field] !== 'string' || !expected[field].trim()) {
                throw new Error(`Configure expectedPayload.${field} in ${validationFile}`);
            }
        }
        if (expected.ctx_slot_type !== type || typeof expected.nonPersonalizedAds !== 'boolean') {
            throw new Error(`Invalid ${type} slot type or nonPersonalizedAds in ${validationFile}`);
        }
        const validSizes = sizes => Array.isArray(sizes) && sizes.length > 0 &&
            sizes.every(size => typeof size === 'string' && /^\d+x\d+$/.test(size)) && new Set(sizes).size === sizes.length;
        if (!validSizes(rules.requestedAdSizes)) {
            throw new Error(`Configure requestedAdSizes in ${validationFile}`);
        }
        if (rules.allowedRequestedAdSizeSets !== undefined &&
            (!Array.isArray(rules.allowedRequestedAdSizeSets) || !rules.allowedRequestedAdSizeSets.length ||
                rules.allowedRequestedAdSizeSets.some(sizes => !validSizes(sizes)))) {
            throw new Error(`Configure allowedRequestedAdSizeSets as nonempty arrays of unique ad sizes in ${validationFile}`);
        }
        return rules;
    };
    const collectionAdValidation = Object.fromEntries(['mid_content', 'footer']
        .map(type => [type, loadValidation('collectionAdValidationFiles', type)]));
    const detailsAdValidation = Object.fromEntries(['mid_content', 'footer']
        .map(type => [type, loadValidation('detailsAdValidationFiles', type)]));
    const allRules = [...Object.values(collectionAdValidation), ...Object.values(detailsAdValidation)];
    if (new Set(allRules.map(rules => rules.expectedPayload.ao_test)).size !== 1) {
        throw new Error('Collection and Details expectations must use the same ao_test');
    }
    const base = loadRunwayCollectionConfig(
        platform,
        options.collectionConfigFile,
        { ...options, appName, appRoot }
    );
    return {
        ...base, componentKey: 'runway_collection_model_details', displayName: 'Runway Collection Model Details',
        adSlotInstances: ['collection:mid_content_0', 'collection:footer', 'details:mid_content_0', 'details:footer'],
        collectionAdValidation, detailsAdValidation,
        navigation: { ...base.navigation,
            adDebugAoTestValue: process.env.AD_DEBUG_AO_TEST || collectionAdValidation.mid_content.expectedPayload.ao_test },
        selectors: { ...base.selectors, ...settings },
    };
}

module.exports = { loadRunwayCollectionModelDetailsConfig };
