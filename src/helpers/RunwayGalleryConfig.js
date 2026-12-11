'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadRunwayCollectionModelDetailsConfig } = require('./RunwayCollectionModelDetailsConfig');

function loadRunwayGalleryConfig(
    platform,
    file = process.env.RUNWAY_GALLERY_CONFIG,
    options = {}
) {
    if (platform !== 'ios') throw new Error('Runway gallery currently supports iOS only');
    const appName = options.appName || process.env.APP || 'vogue';
    const appRoot = path.resolve(options.appRoot || process.cwd());
    const filename = path.resolve(
        appRoot,
        file || `apps/${appName}/config/runway-gallery.ios.json`
    );
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    settings.sourceTab = process.env.RUNWAY_GALLERY_SOURCE_TAB || settings.sourceTab;
    if (!['collection', 'details'].includes(settings.sourceTab)) throw new Error('Gallery sourceTab must be collection or details');
    for (const key of ['gallerySlideSelector', 'runwayModelSelector', 'validationFile']) {
        if (typeof settings[key] !== 'string' || !settings[key].trim()) throw new Error(`Configure ${key} in ${filename}`);
    }
    settings.maxDebuggerRevealAdjustments ??= 8;
    for (const key of ['maxGallerySwipes', 'maxAds', 'adIntervalImages', 'maxDebuggerRevealAdjustments']) {
        if (!Number.isInteger(settings[key]) || settings[key] < 1) throw new Error(`${key} must be a positive integer`);
    }
    settings.minAds ??= 0;
    if (!Number.isInteger(settings.minAds) || settings.minAds < 0 || settings.minAds > settings.maxAds || settings.maxAds > 10) {
        throw new Error('Gallery requires 0 <= minAds <= maxAds <= 10');
    }
    const swipe = settings.swipe;
    if (!swipe || ![swipe.startX, swipe.endX, swipe.y].every(value => Number.isFinite(value) && value > 0 && value < 1) ||
        swipe.startX <= swipe.endX || !Number.isInteger(swipe.durationMs) || swipe.durationMs <= 0 ||
        !Number.isInteger(swipe.settleMs) || swipe.settleMs < 0) throw new Error('Configure a bounded right-to-left gallery swipe');
    swipe.axis ??= 'horizontal';
    swipe.fallbackAxis ??= 'vertical';
    swipe.startY ??= 0.8;
    swipe.endY ??= 0.2;
    swipe.x ??= 0.5;
    swipe.progressTimeoutMs ??= 6000;
    if (![swipe.axis, swipe.fallbackAxis].every(axis => ['horizontal', 'vertical'].includes(axis)) ||
        ![swipe.x, swipe.startY, swipe.endY].every(value => Number.isFinite(value) && value > 0 && value < 1) ||
        swipe.startY <= swipe.endY || !Number.isInteger(swipe.progressTimeoutMs) || swipe.progressTimeoutMs < 1) {
        throw new Error('Configure horizontal/vertical gallery axes, bounded vertical coordinates and a positive progressTimeoutMs');
    }
    const validationFile = path.resolve(path.dirname(filename), settings.validationFile);
    const rules = JSON.parse(fs.readFileSync(validationFile, 'utf8'));
    if (!rules.expectedPayload || typeof rules.expectedPayload !== 'object' || Array.isArray(rules.expectedPayload) || !Object.keys(rules.expectedPayload).length) {
        throw new Error(`Configure expectedPayload in ${validationFile}`);
    }
    if (typeof rules.adUnitIdPattern !== 'string') throw new Error(`Configure adUnitIdPattern in ${validationFile}`);
    new RegExp(rules.adUnitIdPattern);
    if (rules.allowedRequestedAdSizeSets !== undefined && (!Array.isArray(rules.allowedRequestedAdSizeSets) ||
        !rules.allowedRequestedAdSizeSets.length || rules.allowedRequestedAdSizeSets.some(sizes =>
            !Array.isArray(sizes) || !sizes.length || sizes.some(size => typeof size !== 'string' || !/^\d+x\d+$/.test(size))))) {
        throw new Error('Gallery allowedRequestedAdSizeSets must contain nonempty size arrays');
    }
    if (rules.requiredArrayFields !== undefined && (!Array.isArray(rules.requiredArrayFields) ||
        rules.requiredArrayFields.some(field => typeof field !== 'string' || !field.trim()))) {
        throw new Error('Gallery requiredArrayFields must contain nonempty field names');
    }
    const base = loadRunwayCollectionModelDetailsConfig(
        platform,
        options.modelDetailsConfigFile,
        { ...options, appName, appRoot }
    );
    return { ...base, componentKey: 'runway_gallery', displayName: 'Runway Full-screen Gallery',
        expectedCnsVersion: rules.expectedPayload.ctx_cns_version || base.expectedCnsVersion,
        navigation: { ...base.navigation, adDebugAoTestValue: process.env.AD_DEBUG_AO_TEST || rules.expectedPayload.ao_test || base.navigation.adDebugAoTestValue },
        adSlotInstances: Array.from({ length: settings.minAds }, (_, index) => `gallery:ad_${index + 1}`), galleryAdValidation: rules,
        selectors: { ...base.selectors, ...settings, allowGalleryAdContext: true,
            requireAdPlacementContext: true, requireCopyAction: true, validationFile },
    };
}

module.exports = { loadRunwayGalleryConfig };
