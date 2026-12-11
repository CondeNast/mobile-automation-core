'use strict';

const fs = require('fs');
const path = require('path');
const TemplateRegistry = require('../core/TemplateRegistry');

function loadRunwayCollectionConfig(
    platform,
    file = process.env.RUNWAY_COLLECTION_CONFIG,
    options = {}
) {
    if (!['ios', 'android'].includes(platform)) throw new Error('Runway platform must be ios or android');
    const appName = options.appName || process.env.APP || 'vogue';
    const appRoot = path.resolve(options.appRoot || process.cwd());
    const filename = path.resolve(
        appRoot,
        file || `apps/${appName}/config/runway-collection.${platform}.json`
    );
    const settings = JSON.parse(fs.readFileSync(filename, 'utf8'));
    const requireText = (value, name) => {
        if (typeof value !== 'string' || !value.trim()) {
            throw new Error(`[Runway collection] Configure ${name} in ${filename}`);
        }
    };
    for (const key of ['runwayTab', 'collectionSelector', 'screenPresenceSelector']) {
        requireText(settings[key], key);
    }
    if (!Array.isArray(settings.slots) || !settings.slots.length) {
        throw new Error(`[Runway collection] Add every expected ad to slots in ${filename}`);
    }
    if (settings.scanAdditionalSlots != null && typeof settings.scanAdditionalSlots !== 'boolean') {
        throw new Error('scanAdditionalSlots must be boolean');
    }
    if (settings.scanAdditionalSlots && (settings.slots.length !== 1 || !/_0$/.test(settings.slots[0].name))) {
        throw new Error('Scanning additional slots requires one reviewed baseline slot ending in _0');
    }
    const seen = new Set();
    if (settings.expectedCnsVersion != null) requireText(settings.expectedCnsVersion, 'expectedCnsVersion');
    for (const slot of settings.slots) {
        for (const key of ['name', 'adSlotType', 'ctx_template', 'channel', 'adUnitPath', 'content_type']) {
            requireText(slot[key], `slots[].${key}`);
        }
        if (seen.has(slot.name)) throw new Error(`Duplicate expected slot: ${slot.name}`);
        seen.add(slot.name);
        if (!Array.isArray(slot.expectedAdSizes) || !slot.expectedAdSizes.length ||
            slot.expectedAdSizes.some(size => typeof size !== 'string' || !/^\d+x\d+$/.test(size))) {
            throw new Error(`Configure expectedAdSizes for ${slot.name}`);
        }
        if (slot.expectedPayload != null && (typeof slot.expectedPayload !== 'object' || Array.isArray(slot.expectedPayload))) {
            throw new Error(`expectedPayload must be a field/value object for ${slot.name}`);
        }
        requireText(slot.expectedPayload?.ctx_page_slug, `slots[${slot.name}].expectedPayload.ctx_page_slug`);
    }
    if (settings.scanAdditionalSlots && settings.slots[0].name !== `${settings.slots[0].adSlotType}_0`) {
        throw new Error('The baseline name must match adSlotType_0');
    }
    settings.targetAds = Number(process.env.RUNWAY_TARGET_ADS ?? settings.targetAds ?? 10);
    settings.maxAds ??= Math.max(50, settings.targetAds * 5);
    for (const [key, fallback] of Object.entries({ targetAds: 10, maxAds: 50, maxScrollsPerAd: 25, navigationScrolls: 20, adSearchTimeoutMs: 180000 })) {
        settings[key] ??= fallback;
        if (!Number.isInteger(settings[key]) || settings[key] < 1) throw new Error(`${key} must be a positive integer`);
    }
    if (settings.maxAds < settings.targetAds) throw new Error('maxAds must be at least targetAds');
    if (!settings.scanAdditionalSlots && settings.slots.length < settings.targetAds) {
        throw new Error('Configure at least targetAds expected slots, or enable scanAdditionalSlots with a reviewed slot-zero baseline');
    }
    const defaults = {
        major: { startY: 0.78, endY: 0.28, durationMs: 650, settleMs: 1200 },
        minor: { startY: 0.58, endY: 0.43, durationMs: 350, settleMs: 800 },
    };
    settings.scrolling = Object.fromEntries(Object.entries(defaults).map(([kind, values]) => {
        const gesture = { ...values, ...(settings.scrolling?.[kind] || {}) };
        if (![gesture.startY, gesture.endY].every(value => Number.isFinite(value) && value > 0 && value < 1)
            || gesture.startY <= gesture.endY
            || !Number.isInteger(gesture.durationMs) || gesture.durationMs <= 0
            || !Number.isInteger(gesture.settleMs) || gesture.settleMs < 0) {
            throw new Error(`Invalid ${kind} scrolling configuration`);
        }
        return [kind, gesture];
    }));
    if (settings.scrolling.major.startY - settings.scrolling.major.endY <=
        settings.scrolling.minor.startY - settings.scrolling.minor.endY) {
        throw new Error('Major scroll distance must exceed minor scroll distance');
    }
    const expectedSlots = settings.scanAdditionalSlots
        ? Array.from({ length: settings.targetAds }, (_, index) => ({ ...settings.slots[0], name: `${settings.slots[0].adSlotType}_${index}` }))
        : settings.slots.slice(0, settings.targetAds);
    const home = TemplateRegistry.get('home', appName, platform, appRoot).config;
    const setupFile = path.resolve(
        appRoot,
        options.setupFile || `apps/${appName}/config/runway-setup.${platform}.json`
    );
    const setup = JSON.parse(fs.readFileSync(setupFile, 'utf8'));
    const base = { ...home, ...setup, selectors: { ...home.selectors, ...setup.selectors } };
    // Reuse overlay controls only; never inherit Homepage targeting or its scroll reset.
    const overlay = Object.fromEntries(Object.entries(base.selectors).filter(([key]) =>
        /^(adDebug|copyDebug|closeOverlay|advertisementLabel)/.test(key)));
    return {
        ...base,
        componentKey: 'runway_collection', displayName: 'Runway Collection Landing Page',
        ctx_template: null, channel: null, adSlotType: null,
        expectedCnsVersion: settings.expectedCnsVersion || base.expectedCnsVersion,
        adSlotInstances: expectedSlots.map(slot => slot.name),
        selectors: {
            ...overlay,
            ...settings,
            slots: expectedSlots,
            cnt_platform: settings.cntPlatform || `${appName}_app`,
            env_device_type: platform,
        },
        navigation: {
            ...base.navigation,
            adDebugAoTestValue: process.env.AD_DEBUG_AO_TEST || settings.adDebugAoTestValue || base.navigation.adDebugAoTestValue,
        },
    };
}

module.exports = { loadRunwayCollectionConfig };
