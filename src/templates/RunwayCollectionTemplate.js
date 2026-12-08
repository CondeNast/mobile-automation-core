'use strict';

const fs = require('fs');
const path = require('path');
const { recordSessionFailure } = require('../helpers/SessionHealth');
const BaseTemplate = require('../core/BaseTemplate');
const CollectionAdScroller = require('../helpers/CollectionAdScroller');
const AdDebuggerOverlay = require('../helpers/AdDebuggerOverlay');
const validators = {
    contextual: require('../validators/RunwayContextualTargetingValidator'),
    debugInfo: require('../validators/DebugInfoValidator'),
    ias: require('../validators/IASValidator'),
    permutive: require('../validators/PermutiveValidator'),
    rendering: require('../validators/RunwayAdRenderingValidator'),
    collectionDebugger: require('../validators/CollectionDebuggerValidator'),
};

function reportValue(value) {
    if (Array.isArray(value)) return value.map(reportValue);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, reportValue(value[key])]));
    }
    return value;
}

class RunwayCollectionTemplate extends BaseTemplate {
    constructor(config, adapters) {
        super(config, adapters);
        this.scroller = adapters.collectionScroller || new CollectionAdScroller();
        this.overlay = adapters.debuggerOverlay || new AdDebuggerOverlay();
    }

    async _scroll(kind) {
        await this.overlay.assertClosed(this.config.selectors);
        await this._dismissImageArchivePopup();
        await this.scroller.scroll(kind, this.config.selectors.scrolling);
    }

    async _findAd(first) {
        const sel = this.config.selectors;
        const startedAt = Date.now();
        // The previous overlay is closed before this method is called again.
        await this.overlay.assertClosed(sel);
        if (!first) await this._scroll('major');
        console.log(`  [Runway collection] Searching for ${first ? 'first' : 'next'} ad debugger`);
        for (let scroll = 0; scroll < sel.maxScrollsPerAd; scroll++) {
            if (Date.now() - startedAt >= sel.adSearchTimeoutMs) {
                await this._saveEvidence('collection-search-timeout');
                throw new Error('Collection ad search timed out; coverage could not be confirmed');
            }
            await this._dismissImageArchivePopup();
            const tapped = await this.adReader.tapVisibleAdDebugButton(sel);
            if (tapped || await this.overlay.isOpen(sel)) return true;
            if (scroll + 1 < sel.maxScrollsPerAd) await this._scroll('minor');
            if ((scroll + 1) % 5 === 0) {
                console.log(`  [Runway collection] No debugger after ${scroll + 1}/${sel.maxScrollsPerAd} search scrolls`);
            }
        }
        return false;
    }

    async _saveEvidence(label) {
        if (browser.__sessionUnavailable || browser.__sessionUnresponsive) return;
        const runId = browser.__reportManager?.run?.runId;
        if (!runId) return;
        const directory = browser.__reportManager.outputDir || path.resolve('reports', `run-${runId}`);
        try {
            fs.mkdirSync(directory, { recursive: true });
            fs.writeFileSync(path.join(directory, `${label}.xml`), await driver.getPageSource());
            await driver.saveScreenshot(path.join(directory, `${label}.png`));
        } catch (error) {
            recordSessionFailure(browser, error);
            console.warn(`[Runway collection] Could not save ${label} evidence (${error.name})`);
        }
    }

    async _findVisible(selector) {
        for (const element of await $$(selector)) {
            if (await element.isDisplayed()) return element;
        }
        return null;
    }

    async _dismissImageArchivePopup() {
        const sel = this.config.selectors;
        if (!sel.imageArchivePopup || !sel.imageArchivePopupClose) return false;
        const popup = await this._findVisible(sel.imageArchivePopup);
        if (!popup) return false;
        const close = await this._findVisible(sel.imageArchivePopupClose);
        if (!close) throw new Error('Image archive popup is visible but its Close button was not found');
        await close.click();
        await popup.waitForDisplayed({ reverse: true, timeout: 5000 });
        console.log('  [Runway collection] Closed image archive popup');
        return true;
    }

    async navigate() {
        const sel = this.config.selectors;
        const tab = await $(sel.runwayTab);
        await tab.waitForDisplayed({ timeout: 30000 });
        await tab.click();
        for (let scroll = 0; scroll <= sel.navigationScrolls; scroll++) {
            await this._dismissImageArchivePopup();
            const collection = await this._findVisible(sel.collectionSelector);
            if (collection) {
                await collection.click();
                await $(sel.screenPresenceSelector).waitForDisplayed({ timeout: 30000 });
                await this._dismissImageArchivePopup();
                await this._saveEvidence('collection-entry');
                return;
            }
            if (scroll < sel.navigationScrolls) await this.gestures.moduleScroll();
        }
        throw new Error('The configured collection was not found in the Runway tab');
    }

    async validateAppFunctionality() {
        await this._dismissImageArchivePopup();
        await $(this.config.selectors.screenPresenceSelector).waitForDisplayed({ timeout: 30000 });
    }

    async validateAdFunctionality() {
        const sel = this.config.selectors;
        const rm = browser.__reportManager;
        if (!rm) throw new Error('Runway collection requires the WDIO ReportManager hook');
        const observed = new Set();
        const checked = new Set();
        const failures = [];
        const expected = new Map(sel.slots.map(slot => [slot.name, slot]));
        let inspectCurrentViewport = true;
        rm.setAdCoverage([...expected.keys()], []);
        // Start where collection navigation landed. Tapping HOME here would leave the collection.
        for (let attempt = 0; attempt < sel.maxAds && checked.size < sel.targetAds; attempt++) {
            const tapped = await this._findAd(inspectCurrentViewport);
            inspectCurrentViewport = false;
            if (!tapped) {
                await this._saveEvidence('collection-scan-end');
                break;
            }
            let payload;
            try {
                payload = await this.adReader.readAdDebugPayload(sel);
            } finally {
                // Keep the captured data in memory; dismiss the modal before comparing anything.
                let closed = false;
                try { closed = await this.overlay.close(sel); } catch (_) {}
                if (!closed) {
                    const ctx = rm.createAdContext(payload?.ctx_slot_name || payload?.slot_name || 'debugger-close-failure');
                    ctx.assert('debugger_closed', true, false, 'INTERACTION');
                    await this._saveEvidence('collection-close-failure');
                    throw new Error('Could not close the collection ad debugger; no comparisons or scrolling performed');
                }
            }
            console.log('  [Runway collection] Debugger closed; comparing captured JSON');
            const name = payload.ctx_slot_name || payload.slot_name;
            const slot = expected.get(name);
            if (!name) throw new Error('Ad debugger did not expose a slot name');
            if (observed.has(name)) {
                console.log(`  [Runway collection] Revisited ${name}; debugger closed, adjusting with a minor scroll`);
                await this._scroll('minor');
                // Inspect where the minor adjustment landed. Another major
                // scroll here can push the next unvalidated ad past the viewport.
                inspectCurrentViewport = true;
                continue;
            }
            observed.add(name);
            rm.setAdCoverage([...expected.keys()], [...observed]);
            console.log(`  [Runway collection] Validating ${name} (${observed.size} unique ads observed)`);
            const ctx = rm.createAdContext(name);
            ctx.assert('configured_collection_slot', true, Boolean(slot), 'COVERAGE');
            if (!slot) {
                failures.push(`Unexpected collection slot ${name}; add its reviewed expectations`);
                await this._saveEvidence('collection-unexpected-slot');
                break;
            }
            const nextName = sel.slots[checked.size].name;
            if (!ctx.assert('collection_slot_order', nextName, name, 'COVERAGE')) {
                failures.push(`Collection scan skipped ${nextName} and reached ${name}; stopping to preserve evidence`);
                await this._saveEvidence('collection-slot-gap');
                break;
            }
            checked.add(name);
            const config = {
                ...this.config, adSlotType: slot.adSlotType,
                ctx_template: slot.ctx_template, channel: slot.channel,
                selectors: { ...sel, adUnitPath: slot.adUnitPath, expectedAdSizes: slot.expectedAdSizes,
                    content_type: slot.content_type, loadedAdSizePresenceOnly: true },
            };
            for (const [key, validator] of Object.entries(validators)) {
                try { validator.validate({ payload, config, ctx, slotName: slot.name }); }
                catch (error) { ctx.assert(`${key}_completed`, true, false, 'DEBUG_INFO'); }
            }
            // Reviewed constants can cover additional debugger fields without freezing dynamic IDs.
            for (const [field, value] of Object.entries(slot.expectedPayload || {})) {
                if (validators.collectionDebugger.isDynamicField(field)) continue;
                const structured = value !== null && typeof value === 'object';
                ctx.assert(`expected_payload:${field}`,
                    structured ? JSON.stringify(reportValue(value)) : value,
                    structured ? JSON.stringify(reportValue(payload[field])) : payload[field], 'DEBUG_INFO');
            }
            this._logSlot(name, payload, {
                adUnitId: slot.adUnitPath,
                ctx_template: slot.ctx_template,
                ctx_page_channel: slot.channel,
                ctx_cns_version: config.expectedCnsVersion,
                ctx_slot_name: slot.name,
                ctx_slot_type: slot.adSlotType,
                content_type: slot.content_type,
                ...Object.fromEntries(Object.entries(slot.expectedPayload || {})
                    .filter(([field]) => !validators.collectionDebugger.isDynamicField(field))),
            });
            console.log(`  [Runway collection] ${name}: ${ctx.passed() ? 'PASSED' : 'FAILED'} (${checked.size}/${sel.targetAds} checked)`);
            if (!ctx.passed()) failures.push(`${name}: ${ctx.failures().join(', ')}`);
            rm.setAdCoverage([...expected.keys()], [...observed]);
        }
        const missing = [...expected.keys()].filter(name => !observed.has(name));
        if (checked.size < sel.targetAds) {
            failures.push(`Checked ${checked.size}/${sel.targetAds} required ads within the search/maxAds limits`);
        }
        if (missing.length) failures.push(`Missing expected collection ads: ${missing.join(', ')}`);
        if (failures.length) throw new Error(failures.join('\n'));
    }
}

module.exports = RunwayCollectionTemplate;
