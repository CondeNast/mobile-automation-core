'use strict';

const path = require('path');
const fs   = require('fs');

const ARCHETYPES = {
    ListingPanelTemplate: require('../templates/ListingPanelTemplate'),
    DetailPanelTemplate:  require('../templates/DetailPanelTemplate'),
    NoAdPanelTemplate:    require('../templates/NoAdPanelTemplate'),
    VideoPanelTemplate:   require('../templates/VideoPanelTemplate'),
};

// App-specific archetypes are loaded dynamically from apps/<appName>/templates/
// so shared framework code has no dependency on any app's templates.
function loadAppArchetypes(appName, appRoot) {
    const dir = path.resolve(appRoot, `apps/${appName}/templates`);
    if (!fs.existsSync(dir)) return {};
    return fs.readdirSync(dir)
        .filter(f => f.endsWith('.js'))
        .reduce((acc, f) => {
            const mod = require(path.join(dir, f));
            if (mod && mod.name) acc[mod.name] = mod;
            return acc;
        }, {});
}

/**
 * Recursively merges override into base. Override wins on every conflict.
 * Arrays and null values are replaced wholesale, not merged.
 */
function deepMerge(base, override) {
    const result = { ...base };
    for (const [key, val] of Object.entries(override)) {
        const baseVal = result[key];
        if (
            val !== null &&
            typeof val === 'object' &&
            !Array.isArray(val) &&
            baseVal !== null &&
            typeof baseVal === 'object' &&
            !Array.isArray(baseVal)
        ) {
            result[key] = deepMerge(baseVal, val);
        } else {
            result[key] = val;
        }
    }
    return result;
}

/**
 * Maps a component key to its archetype class and merges the three config sources:
 *   - config/registry/components.json          → what the component IS (facts, GAM values, archetype)
 *   - config/apps/<app>.json                   → shared selectors that work on both platforms
 *   - config/apps/<app>.<platform>.json        → platform-specific overrides (wins on conflict)
 *
 * As the testing team standardises on unified Accessibility IDs, selectors move from the
 * platform override files into the shared base — no code changes required.
 *
 * Usage in a brand repo spec file:
 *   const { TemplateRegistry } = require('@condenast/mobile-automation-core');
 *   const { TemplateClass, config } = TemplateRegistry.get('home_feed', 'wired', 'ios');
 *
 * appRoot defaults to process.cwd() — the brand repo root when tests are run
 * from that directory (the standard wdio/jest invocation pattern). Pass an
 * explicit absolute path only when the working directory is not the repo root.
 */
class TemplateRegistry {
    static get(componentKey, appName, platform, appRoot) {
        const root = path.resolve(appRoot || process.cwd());

        const components = TemplateRegistry._loadComponents(appName, root);
        const appConfig  = TemplateRegistry._loadAppConfig(appName, platform, root);

        const component = components.components[componentKey];
        if (!component) {
            const known = Object.keys(components.components).join(', ');
            throw new Error(
                `Unknown component: "${componentKey}". Known components: ${known}`
            );
        }

        const allArchetypes = { ...ARCHETYPES, ...loadAppArchetypes(appName, root) };
        const TemplateClass = allArchetypes[component.archetype];
        if (!TemplateClass) {
            throw new Error(
                `Unknown archetype: "${component.archetype}" on component "${componentKey}". ` +
                `Add a class in src/templates/ (shared) or apps/${appName}/templates/ (app-specific).`
            );
        }

        // Strip metadata keys (prefixed with _) — those are notes, not selectors.
        // Also extract adSlotInstances and phase3Config if the platform config overrides them.
        const rawTemplate = (appConfig.templates || {})[componentKey] || {};
        const platformSlotInstances = Array.isArray(rawTemplate.adSlotInstances)
            ? rawTemplate.adSlotInstances : null;
        const platformPhase3Config = rawTemplate.phase3Config || {};
        const templateSelectors = Object.fromEntries(
            Object.entries(rawTemplate)
                .filter(([k]) => !k.startsWith('_') && k !== 'adSlotInstances' && k !== 'phase3Config')
        );

        const config = {
            componentKey,
            displayName:        component.displayName,
            archetype:          component.archetype,
            ctx_template:       component.ctx_template,
            channel:            component.channel,
            adSlotType:         component.adSlotType,
            validators:         component.validators ?? [],
            adSlotInstances:    platformSlotInstances ?? component.adSlotInstances,
            scrollSteps:        component.scrollSteps  ?? null,
            patternRules:       component.patternRules ?? {},
            // Platform file wins on phase3Config — Android can override modulesPerAd, targetAds, etc.
            phase3Config:       { ...(component.phase3Config ?? {}), ...platformPhase3Config },
            verified:           component._verified || false,
            appName,
            platform,
            appRoot:             root,
            bundleId:           appConfig.bundleId,
            expectedCnsVersion: appConfig.expectedCnsVersion || null,
            auth:               appConfig.auth       || {},
            consent:            appConfig.consent    || {},
            debug:              appConfig.debug      || {},
            navigation:         appConfig.navigation || {},
            ftue:               appConfig.ftue        || {},
            preferences:        appConfig.preferences || {},
            selectors:          templateSelectors,
        };

        return { TemplateClass, config };
    }

    static _loadComponents(appName, root) {
        const p = path.resolve(root, `apps/${appName}/config/components.json`);
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    }

    /**
     * Loads the merged app config for the given app + platform.
     * Reads apps/<app>/config/app.json (shared base) first, then deep-merges
     * apps/<app>/config/app.<platform>.json on top. At least one must exist.
     */
    static _loadAppConfig(appName, platform, root) {
        const basePath     = path.resolve(root, `apps/${appName}/config/app.json`);
        const overridePath = path.resolve(root, `apps/${appName}/config/app.${platform}.json`);

        const baseExists     = fs.existsSync(basePath);
        const overrideExists = fs.existsSync(overridePath);

        if (!baseExists && !overrideExists) {
            throw new Error(
                `No app config found for "${appName}/${platform}".\n` +
                `Expected at least one of:\n` +
                `  apps/${appName}/config/app.json\n` +
                `  apps/${appName}/config/app.${platform}.json`
            );
        }

        const base     = baseExists     ? JSON.parse(fs.readFileSync(basePath, 'utf8'))     : {};
        const override = overrideExists ? JSON.parse(fs.readFileSync(overridePath, 'utf8')) : {};

        return deepMerge(base, override);
    }
}

module.exports = TemplateRegistry;
