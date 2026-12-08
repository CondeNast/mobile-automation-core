'use strict';

const DEFAULT_HOME_FEED_PHASE3_CONFIG = Object.freeze({
    targetAds: 15,
    modulesPerAd: 3,
    maxScrolls: 80,
    adLoadTimeoutMs: 12000,
    contentLoadTimeoutMs: 10000,
    scrollOverlapRatio: 0.4,
    maxConsecutiveNoProgress: 8,
    maxAdValidationRetries: 2,
    // Strict by default: every ad must follow exactly modulesPerAd unique modules.
    // PHASE3_STRICT_PLACEMENT=false remains an explicit diagnostic-only override.
    strictPlacement: true,
});

const ENV_KEYS = {
    targetAds: 'PHASE3_TARGET_ADS',
    modulesPerAd: 'PHASE3_MODULES_PER_AD',
    maxScrolls: 'PHASE3_MAX_SCROLLS',
    adLoadTimeoutMs: 'PHASE3_AD_LOAD_TIMEOUT_MS',
    contentLoadTimeoutMs: 'PHASE3_CONTENT_LOAD_TIMEOUT_MS',
    scrollOverlapRatio: 'PHASE3_SCROLL_OVERLAP_RATIO',
    maxConsecutiveNoProgress: 'PHASE3_MAX_NO_PROGRESS',
    maxAdValidationRetries: 'PHASE3_MAX_AD_VALIDATION_RETRIES',
    strictPlacement: 'PHASE3_STRICT_PLACEMENT',
};

function positiveNumber(value, fallback, name, integer = true) {
    if (value === undefined || value === null || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0 || (integer && !Number.isInteger(parsed))) {
        throw new Error(`[Home Feed Phase 3] ${name} must be a positive ${integer ? 'integer' : 'number'}; received "${value}".`);
    }
    return parsed;
}

function resolveFeedScrollConfig(config = {}, env = process.env) {
    const merged = { ...DEFAULT_HOME_FEED_PHASE3_CONFIG, ...config };
    for (const [key, envKey] of Object.entries(ENV_KEYS)) {
        if (env[envKey] !== undefined && env[envKey] !== '') merged[key] = env[envKey];
    }

    const strictPlacementEnv = env['PHASE3_STRICT_PLACEMENT'];
    const strictPlacement = strictPlacementEnv !== undefined
        ? strictPlacementEnv === 'true' || strictPlacementEnv === '1'
        : Boolean(merged.strictPlacement);

    const resolved = {
        targetAds: positiveNumber(merged.targetAds, DEFAULT_HOME_FEED_PHASE3_CONFIG.targetAds, 'targetAds'),
        modulesPerAd: positiveNumber(merged.modulesPerAd, DEFAULT_HOME_FEED_PHASE3_CONFIG.modulesPerAd, 'modulesPerAd'),
        maxScrolls: positiveNumber(merged.maxScrolls, DEFAULT_HOME_FEED_PHASE3_CONFIG.maxScrolls, 'maxScrolls'),
        adLoadTimeoutMs: positiveNumber(merged.adLoadTimeoutMs, DEFAULT_HOME_FEED_PHASE3_CONFIG.adLoadTimeoutMs, 'adLoadTimeoutMs'),
        contentLoadTimeoutMs: positiveNumber(merged.contentLoadTimeoutMs, DEFAULT_HOME_FEED_PHASE3_CONFIG.contentLoadTimeoutMs, 'contentLoadTimeoutMs'),
        scrollOverlapRatio: positiveNumber(merged.scrollOverlapRatio, DEFAULT_HOME_FEED_PHASE3_CONFIG.scrollOverlapRatio, 'scrollOverlapRatio', false),
        maxConsecutiveNoProgress: positiveNumber(merged.maxConsecutiveNoProgress, DEFAULT_HOME_FEED_PHASE3_CONFIG.maxConsecutiveNoProgress, 'maxConsecutiveNoProgress'),
        maxAdValidationRetries: positiveNumber(merged.maxAdValidationRetries, DEFAULT_HOME_FEED_PHASE3_CONFIG.maxAdValidationRetries, 'maxAdValidationRetries'),
        strictPlacement,
    };

    if (resolved.scrollOverlapRatio >= 1) {
        throw new Error(`[Home Feed Phase 3] scrollOverlapRatio must be greater than 0 and less than 1; received "${resolved.scrollOverlapRatio}".`);
    }
    return resolved;
}

module.exports = { DEFAULT_HOME_FEED_PHASE3_CONFIG, resolveFeedScrollConfig };
