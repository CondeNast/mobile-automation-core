'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseStringPromise } = require('xml2js');

const RunwayCollectionTemplate = require('./RunwayCollectionTemplate');
const { logJsonValidation, logMissingJsonSlots, logJsonPhase, logJsonPlan } = require('../reporting/JsonValidationLogger');
const { formatAdValidationFailure } = require('../reporting/AdValidationFailure');
const CollectionModelAdValidator = require('../validators/CollectionModelAdValidator');

class RunwayCollectionModelDetailsTemplate extends RunwayCollectionTemplate {
    _setPageCoverage(page, required) {
        this.expectedPlacements ??= new Set(this.config.adSlotInstances);
        this.observedPlacements ??= new Set();
        for (const key of [...this.expectedPlacements]) {
            if (key.startsWith(`${page}:`)) this.expectedPlacements.delete(key);
        }
        for (const slot of required) this.expectedPlacements.add(`${page}:${slot}`);
        for (const key of [...this.observedPlacements]) {
            if (key.startsWith(`${page}:`) && !this.expectedPlacements.has(key)) this.observedPlacements.delete(key);
        }
        browser.__reportManager.setAdCoverage([...this.expectedPlacements], [...this.observedPlacements]);
    }

    async _readImageCount(page) {
        const sel = this.config.selectors;
        let count;
        try {
            await driver.waitUntil(async () => {
                const totals = new Set();
                for (const image of await $$(sel.modelImageSelector)) {
                    const label = await image.getAttribute('label');
                    const match = typeof label === 'string' && label.match(/\b(?:LOOK|DETAILS?)\s+(\d+)\s*\/\s*(\d+)\b/i);
                    if (!match) continue;
                    const index = Number(match[1]);
                    const total = Number(match[2]);
                    if (index > 0 && index <= total) totals.add(total);
                }
                if (totals.size > 1) throw new Error(`Conflicting image totals on the ${page} tab`);
                count = totals.size === 1 ? [...totals][0] : undefined;
                return count !== undefined;
            }, { timeout: 30000, interval: 500,
                timeoutMsg: `Could not determine the ${page} image count from gallery labels` });
        } catch (error) {
            await this._saveEvidence(`collection-model-details-${page}-image-count-failure`);
            throw error;
        }
        console.log(`[Runway model] ${page}: detected ${count} images`);
        return count;
    }

    async _readVisibleImageRange(page, total) {
        const labels = [];
        const selector = this.config.selectors.modelImageSelector;
        if (this._lastScanTree && selector.startsWith('~')) {
            const walk = node => {
                if (!node || typeof node !== 'object') return;
                const attrs = node.$;
                if (attrs?.name === selector.slice(1) && attrs.visible === 'true') labels.push(attrs.label || '');
                for (const [key, value] of Object.entries(node)) {
                    if (key !== '$') (Array.isArray(value) ? value : [value]).forEach(walk);
                }
            };
            walk(this._lastScanTree);
        } else {
            for (const image of await $$(selector)) {
                if (await image.isDisplayed()) labels.push(await image.getAttribute('label'));
            }
        }
        const pattern = page === 'details' ? /\bDETAILS?\s+(\d+)\s*\/\s*(\d+)\b/i : /\bLOOK\s+(\d+)\s*\/\s*(\d+)\b/i;
        const indices = labels.flatMap(label => {
            if (typeof label !== 'string' || /ADVERTISEMENT|TRENDING NOW/i.test(label)) return [];
            const match = label.match(pattern);
            const index = Number(match?.[1]);
            return match && Number(match[2]) === total && index > 0 && index <= total ? [index] : [];
        });
        return indices.length ? { first: Math.min(...indices), last: Math.max(...indices) } : null;
    }

    _modelLabelKey(label) {
        return label.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .toUpperCase().replace(/READY-T0-WEAR/g, 'READY-TO-WEAR')
            .replace(/[^A-Z0-9]+/g, ' ').trim();
    }

    async _findCollectionImage(candidate) {
        const expected = this._modelLabelKey(`${candidate.designer} ${candidate.season}`);
        const season = this._modelLabelKey(candidate.season);
        for (const image of await $$(this.config.selectors.collectionImageSelector)) {
            if (!await image.isDisplayed()) continue;
            const label = await image.getAttribute('name');
            if (typeof label !== 'string') continue;
            const key = this._modelLabelKey(label);
            // The exact brand was selected before scanning. Some collection
            // cards expose only their season rather than repeating the designer.
            if (key === expected || key === season) {
                return { image, label: key === season ? `${candidate.designer}, ${label.trim()}` : label.trim() };
            }
        }
        return null;
    }

    async _waitForCollectionImage(candidate, timeout) {
        let match;
        const timeoutMsg = `Season ${candidate.season} not visible for ${candidate.designer}`;
        try {
            await driver.waitUntil(async () => {
                await this._dismissImageArchivePopup();
                match = await this._findCollectionImage(candidate);
                return Boolean(match);
            }, { timeout, interval: 500, timeoutMsg });
        } catch (error) {
            const { isSessionUnavailable, isTransportTimeout, isConnectionRefused } = require('../helpers/SessionHealth');
            if (isSessionUnavailable(error) || isTransportTimeout(error) || isConnectionRefused(error) ||
                !String(error.message).includes(timeoutMsg)) throw error;
        }
        return match || null;
    }

    async _restoreListingSearch() {
        const sel = this.config.selectors;
        for (let scroll = 0; scroll <= sel.navigationScrolls; scroll++) {
            const search = await this._findVisible(sel.collectionSearchSelector);
            if (search) return;
            if (scroll < sel.navigationScrolls) {
                await this.overlay.assertClosed(sel);
                const up = sel.scrolling.major;
                await this.scroller.scroll('reset', { reset: { ...up, startY: up.endY, endY: up.startY } });
            }
        }
        throw new Error('Collections brand search could not be restored after scrolling');
    }

    async _closeSearchKeyboard() {
        if (typeof driver.isKeyboardShown === 'function' && await driver.isKeyboardShown()) {
            await driver.hideKeyboard();
        }
    }

    async _returnToStaticCandidateSearch() {
        const sel = this.config.selectors;
        // A brand result can open a separate collection list. Return through
        // that list and the brand picker before starting the next candidate.
        for (let depth = 0; depth < 4; depth++) {
            if (await this._findVisible(sel.collectionSearchSelector)) return;
            const back = await this._findVisible(sel.brandSearchBackSelector);
            if (!back) break;
            await back.click();
            await driver.pause(500);
        }
        await this._restoreListingSearch();
    }

    async _searchModelCandidate(candidate) {
        const sel = this.config.selectors;
        await this._returnToStaticCandidateSearch();
        const searchEntry = await $(sel.collectionSearchSelector);
        await searchEntry.waitForDisplayed({ timeout: 10000 });
        // This field is a navigation control: tapping opens the brand picker
        // and removes it from the tree. Never send text to the old element.
        await searchEntry.click();
        const brandInput = await $(sel.brandSearchInputSelector);
        await brandInput.waitForDisplayed({ timeout: 10000 });
        await brandInput.setValue(candidate.designer);
        await this._closeSearchKeyboard();
        await driver.pause(1200);
        let brand;
        await driver.waitUntil(async () => {
            for (const result of await $$(sel.brandResultSelector)) {
                if (!await result.isDisplayed()) continue;
                const name = await result.getAttribute('name');
                if (typeof name === 'string' && this._modelLabelKey(name) === this._modelLabelKey(candidate.designer)) {
                    brand = result;
                    return true;
                }
            }
            return false;
        }, { timeout: 10000, interval: 500, timeoutMsg: `Brand search returned no exact result for ${candidate.designer}` })
            .catch(async error => {
                const { isSessionUnavailable, isTransportTimeout, isConnectionRefused } = require('../helpers/SessionHealth');
                if (isSessionUnavailable(error) || isTransportTimeout(error) || isConnectionRefused(error)) throw error;
                // A normal bounded wait without a matching brand is a missing candidate.
                if (!String(error.message).includes('Brand search returned no exact result')) throw error;
            });
        if (!brand) return null;
        console.log(`[Runway model] Opening brand search result: ${candidate.designer}`);
        // Click the named brand row, never its adjacent Follow (+) button.
        await brand.click();
        console.log(`[Runway model] Waiting for ${candidate.season} in ${candidate.designer} results before scrolling`);
        for (let scroll = 0; scroll <= sel.navigationScrolls; scroll++) {
            const match = await this._waitForCollectionImage(candidate,
                scroll === 0 ? (sel.seasonSearchWaitMs ?? 20000) : (sel.seasonScrollWaitMs ?? 3000));
            if (scroll === 0) await this._saveEvidence('collection-model-details-brand-results');
            if (match) {
                console.log(`[Runway model] Found ${candidate.season} after ${scroll} result scroll(s)`);
                return match;
            }
            if (sel.collectionNoResultsSelector && await this._findVisible(sel.collectionNoResultsSelector)) {
                console.log(`[Runway model] No collection results for ${candidate.designer}; trying next configured candidate`);
                return null;
            }
            if (scroll < sel.navigationScrolls) {
                console.log(`[Runway model] ${candidate.season} not visible after waiting; searching with scroll ${scroll + 1}/${sel.navigationScrolls}`);
                await this._scroll('minor');
            }
        }
        return null;
    }

    async _returnToCollectionListing() {
        const sel = this.config.selectors;
        await this.overlay.assertClosed(sel);
        const back = await $(sel.collectionBackSelector);
        await back.waitForDisplayed({ timeout: 10000 });
        await back.click();
        await this._returnToStaticCandidateSearch();
        await this._dismissImageArchivePopup();
    }

    async navigate() {
        await super.navigate();
        const sel = this.config.selectors;
        const candidates = sel.modelCandidates;
        this.selectionAttempts = [];
        for (const [index, candidate] of candidates.entries()) {
            const requested = `${candidate.designer}, ${candidate.season}`;
            console.log(`[Runway model] Static candidate ${index + 1}/${candidates.length}: searching for ${requested}`);
            const match = await this._searchModelCandidate(candidate);
            if (!match) {
                this.selectionAttempts.push({ label: requested, hasDetails: false, reason: 'not found' });
                console.log(`[Runway model] Skipping ${requested}: exact collection not found`);
                await this._saveEvidence(`collection-model-details-candidate-${index + 1}-not-found`);
                continue;
            }
            const { image, label } = match;
            this.selectedCollectionLabel = label;
            this.collectionTitle = label.split(',')[0].trim();
            console.log(`[Runway model] Opening configured model image: ${label}`);
            await image.click();
            await this.validateAppFunctionality();
            await $(sel.collectionTabSelector).waitForDisplayed({ timeout: 30000 });
            const hasDetails = Boolean(await this._findVisible(sel.detailsTabSelector));
            this.selectionAttempts.push({ label, hasDetails });
            await this._saveEvidence(`collection-model-details-candidate-${index + 1}-${hasDetails ? 'selected' : 'no-details'}`);
            if (hasDetails) {
                this.requireSelectedDetails = true;
                console.log(`[Runway model] Selected ${label}: Details available; both ad tests will use this collection`);
                await this._saveEvidence('collection-model-details-entry');
                return;
            }
            console.log(`[Runway model] Skipping ${label}: no Details tab`);
            if (index + 1 < candidates.length) await this._returnToCollectionListing();
        }
        await this._saveEvidence('collection-model-details-no-eligible-model');
        const labels = this.selectionAttempts.map(item => `${item.label} (${item.reason || 'no Details tab'})`).join('; ');
        throw new Error(`No configured collection with Details found. Tried: ${labels}`);
    }

    async validateAppFunctionality() {
        const sel = this.config.selectors;
        if (sel.collectionPagePresenceSelector) {
            await $(sel.collectionPagePresenceSelector).waitForDisplayed({ timeout: 30000 });
            return;
        }
        if (!this.collectionTitle) throw new Error('No collection image has been selected');
        // Use the designer actually selected, rather than a fixed season/model.
        // The listing also contains that title, so its search field must disappear.
        const titleSelector = `-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther" OR type == "XCUIElementTypeButton") AND (name CONTAINS[c] ${JSON.stringify(this.collectionTitle)} OR label CONTAINS[c] ${JSON.stringify(this.collectionTitle)})`;
        await driver.waitUntil(async () => {
            if (await this._findVisible(sel.screenPresenceSelector)) return false;
            return Boolean(await this._findVisible(titleSelector));
        }, { timeout: 30000, interval: 500,
            timeoutMsg: `Collection page did not show ${this.collectionTitle} after leaving the collection listing` });
    }

    async selectTab(page) {
        if (!['collection', 'details'].includes(page)) throw new Error(`Unknown collection tab: ${page}`);
        this.activePage = undefined;
        const sel = this.config.selectors;
        await this.overlay.assertClosed(sel);
        await this._dismissImageArchivePopup();
        // Wait for the tab bar before deciding that an optional Details tab is absent.
        await $(sel.collectionTabSelector).waitForDisplayed({ timeout: 30000 });
        if (page === 'details' && !await this._findVisible(sel.detailsTabSelector)) {
            if (this.requireSelectedDetails) {
                await this._saveEvidence('collection-model-details-selected-details-tab-missing');
                throw new Error(`Details tab is no longer available for selected collection ${this.selectedCollectionLabel}`);
            }
            this._setPageCoverage(page, []);
            await this._saveEvidence('collection-model-details-no-details-tab');
            return false;
        }
        const tab = await $(sel[`${page}TabSelector`]);
        await tab.waitForDisplayed({ timeout: 30000,
            timeoutMsg: `The selected collection does not expose the ${page} tab` });
        await tab.click();
        await $(sel[`${page}SelectedSelector`]).waitForDisplayed({ timeout: 30000,
            timeoutMsg: `The ${page} tab did not become selected` });
        console.log(`[Runway model] Selected ${page} tab for ${this.selectedCollectionLabel || this.collectionTitle || 'the selected model'}`);
        this.activePage = page;
        await this._saveEvidence(`collection-model-details-${page}-entry`);
        return true;
    }

    async _tapModelAdDebugger(inspectedElements, waitForAppearance = false) {
        if (this.validationProgress) this.validationProgress.stage = 'Opening ad debugger';
        try {
            const attempts = waitForAppearance ? 4 : 1;
            for (let attempt = 0; attempt < attempts; attempt++) {
                const tapped = await this.adReader.tapVisibleAdDebugButton(this.config.selectors, inspectedElements, {
                    onOutsideViewport: rect => { this.pendingDebuggerRect = rect; },
                    beforeTap: async () => {
                        this.debuggerTapAttempt = (this.debuggerTapAttempt || 0) + 1;
                        await this._saveEvidence(`collection-model-details-${this.activePage}-before-debugger-tap-${this.debuggerTapAttempt}`);
                    },
                });
                if (tapped) { this.pendingDebuggerRect = null; return true; }
                if (attempt + 1 < attempts && typeof driver !== 'undefined' && typeof driver.pause === 'function') {
                    await driver.pause(500);
                }
            }
            return false;
        } catch (error) {
            this.debuggerInteractionFailed = true;
            await this._saveEvidence(`collection-model-details-${this.activePage}-debugger-tap-failure`);
            throw error;
        }
    }

    _jsonLogDirectory() {
        const runId = browser.__reportManager?.run?.runId;
        return browser.__reportManager?.outputDir || (runId ? path.resolve('reports', `run-${runId}`) : undefined);
    }

    _logJsonAssertions(ctx, page, type, payload) {
        const fileKey = page === 'collection' ? 'collectionAdValidationFiles' : 'detailsAdValidationFiles';
        logJsonValidation({ ctx, payload, outputDir: this._jsonLogDirectory(),
            expectedFile: this.config.selectors[fileKey]?.[type] });
    }

    async _scrollFingerprint() {
        this._lastScanTree = null;
        if (typeof driver === 'undefined') return null;
        // Compare the accessible layout, not video/ad animation pixels or
        // regenerated native element IDs. Both can change at a stationary footer.
        if (typeof driver.getPageSource === 'function') {
            const tree = await parseStringPromise(await driver.getPageSource());
            this._lastScanTree = tree;
            const nodes = [];
            const walk = node => {
                if (!node || typeof node !== 'object') return;
                const attrs = node.$;
                if (attrs?.visible === 'true') {
                    nodes.push(['type', 'name', 'label', 'value', 'x', 'y', 'width', 'height']
                        .map(key => attrs[key] || ''));
                }
                for (const [key, value] of Object.entries(node)) {
                    if (key !== '$') (Array.isArray(value) ? value : [value]).forEach(walk);
                }
            };
            walk(tree);
            if (nodes.length) return crypto.createHash('sha256').update(JSON.stringify(nodes)).digest('hex');
        }
        // Retain a fallback for adapters that cannot provide accessibility XML.
        if (typeof driver.takeScreenshot !== 'function') return null;
        const screenshot = await driver.takeScreenshot();
        return typeof screenshot === 'string' && screenshot.length
            ? crypto.createHash('sha256').update(screenshot).digest('hex') : null;
    }

    async validateAdFunctionality(page) {
        const outputDir = this._jsonLogDirectory();
        this.validationProgress = { page, model: this.selectedCollectionLabel, required: [], results: [],
            unexpected: [], distinctMidContentSlots: true, stage: 'Confirming selected tab',
            logFile: outputDir ? path.join(outputDir, 'json-validation.log') : undefined };
        logJsonPhase({ page, status: 'START', message: this.selectedCollectionLabel || 'Selected model', outputDir });
        try {
            const result = await this._validatePageAdFunctionality(page);
            logJsonPhase({ page, status: 'COMPLETE', message: 'All required ad JSON comparisons completed', outputDir });
            return result;
        } catch (error) {
            const failure = new Error(formatAdValidationFailure(this.validationProgress, error));
            failure.name = 'AdValidationError';
            if (typeof error?.stack === 'string') failure.stack += `\nUnderlying error:\n${error.stack}`;
            logJsonPhase({ page, status: 'ERROR', message: failure.message, outputDir });
            throw failure;
        }
    }

    async _alignVisibleDebugger() {
        const rect = this.pendingDebuggerRect;
        this.pendingDebuggerRect = null;
        if (!rect) return false;
        if (!Object.values(rect).every(Number.isFinite) || rect.width < 8 || rect.width > 80 || rect.height < 8 || rect.height > 80) {
            throw new Error('Cannot safely align debugger with invalid or oversized bounds');
        }
        await this.overlay.assertClosed(this.config.selectors);
        const { height } = await driver.getWindowSize();
        const delta = rect.y + rect.height / 2 - height * 0.55;
        const distance = Math.min(Math.abs(delta) / height, 0.08);
        if (distance < 0.01) return false;
        console.log(`[Runway model] Aligning visible debugger with a small ${delta > 0 ? 'downward' : 'upward'} adjustment before another lookup`);
        await this.scroller.scroll('ad-adjust', { 'ad-adjust': {
            startY: 0.55, endY: 0.55 + (delta > 0 ? -distance : distance),
            durationMs: 650, settleMs: 1200,
        } });
        return true;
    }

    async _compareModelAdPayload({ payload, page, slot, required, observed, failures }) {
        const rm = browser.__reportManager;
        const type = payload.ctx_slot_type;
        const name = payload.ctx_slot_name || payload.slot_name;
        const ctx = rm.createAdContext(`${page}:${slot}`, `${this.collectionTitle ? `${this.collectionTitle} — ` : ''}${page}: ${slot} (${name || 'unnamed'})`);
        ctx.assert('slot_presence', true, Boolean(name), 'CONTEXTUAL');
        ctx.assert('slot_type', type, payload.ctx_slot_type, 'CONTEXTUAL');
        ctx.assert('slot_name_contains', true,
            typeof name === 'string' && new RegExp(`^${type}(?:_\\d+)?$`).test(name), 'CONTEXTUAL');
        ctx.assert('ad_unit_available', true,
            typeof payload.adUnitId === 'string' && payload.adUnitId.trim().length > 0, 'DEBUG_INFO');
        ctx.assert('debug_copy_action', true, payload._copyClicked === true, 'DEBUG_INFO');
        const rules = (page === 'collection'
            ? this.config.collectionAdValidation : this.config.detailsAdValidation)?.[type];
        CollectionModelAdValidator.validate({ payload, config: this.config, ctx, rules, page,
            contentIdentity: this.contentIdentity });
        this.validationProgress.results.push({ slot, actualSlot: name, passed: ctx.passed(),
            failedChecks: ctx.assertions.filter(check => check.status === 'FAILED').length });
        this._logJsonAssertions(ctx, page, type, payload);
        if (!this.contentIdentity && ['ctx_page_slug', 'cnt_copilotid'].every(field =>
            typeof payload[field] === 'string' && payload[field].trim().length > 0)) {
            this.contentIdentity = { ctx_page_slug: payload.ctx_page_slug, cnt_copilotid: payload.cnt_copilotid };
        }
        observed.add(slot);
        this.observedPlacements.add(`${page}:${slot}`);
        this._setPageCoverage(page, required);
        await this._saveEvidence(`collection-model-details-${page}-${slot}`);
        console.log(`[Runway model] ${page}:${slot} JSON validation ${ctx.passed() ? 'PASSED' : 'FAILED'}`);
        if (!ctx.passed()) {
            const detail = ctx.failures().join(', ');
            console.log(`[Runway model] ${page}:${slot}: ${detail}`);
            failures.push(`${slot}: ${detail}`);
        }
    }

    async _validatePageAdFunctionality(page) {
        if (!['collection', 'details'].includes(page) || this.activePage !== page) {
            throw new Error('Select the requested collection or details tab before validating ads');
        }
        await $(this.config.selectors[`${page}SelectedSelector`]).waitForDisplayed({ timeout: 30000 });
        const sel = this.config.selectors;
        const rm = browser.__reportManager;
        if (!rm) throw new Error('Collection detail requires the WDIO ReportManager hook');
        this.validationProgress.stage = 'Reading gallery image count';
        const imageCount = await this._readImageCount(page);
        this.validationProgress.imageCount = imageCount;
        // No inline ad after a final block: 28 -> 0, 29..56 -> 1, 57..84 -> 2.
        const availableMidContentCount = Math.max(0, Math.floor((imageCount - 1) / 28));
        const minimumMidContentCount = Math.min(3, availableMidContentCount);
        let midContentCount = minimumMidContentCount;
        const required = [...Array.from({ length: midContentCount }, (_, index) => `mid_content_${index}`), 'footer'];
        this.validationProgress.required = required;
        this._setPageCoverage(page, required);
        logJsonPlan({ page, imageCount, midContentCount, outputDir: this._jsonLogDirectory(),
            expectedFiles: sel[page === 'collection' ? 'collectionAdValidationFiles' : 'detailsAdValidationFiles'] });
        console.log(`[Runway model] ${page} has ${imageCount} images; validating ${midContentCount} mid-content ad(s) and 1 footer ad`);
        const observed = new Set();
        const failures = [];
        const midSlotMap = new Map();
        this.pendingDebuggerRect = null;
        let inspections = 0;
        let lastFingerprint;
        let unchangedScrolls = 0;
        let previousViewport;
        let inspectedElements = new Set();
        let reachedFooter = false;
        // Collection checks each viewport between alternating downward major
        // and minor swipes. Details retains its existing minor-swipe scan.
        let nextScrollKind = page === 'collection' ? 'major' : 'minor';
        let forceMinorScroll = false;
        let highestSeenImage = 0;
        let lastImageCheckpoint;
        for (let step = 0; step <= sel.maxPlacementScrolls && observed.size < required.length; step++) {
            await this.overlay.assertClosed(sel);
            await this._dismissImageArchivePopup();
            const fingerprint = await this._scrollFingerprint();
            const visibleImages = await this._readVisibleImageRange(page, imageCount);
            if (visibleImages) highestSeenImage = Math.max(highestSeenImage, visibleImages.last);
            const nextMid = required.find(slot => slot.startsWith('mid_content_') && !observed.has(slot));
            const boundary = nextMid ? (Number(nextMid.split('_').at(-1)) + 1) * 28 : null;
            const checkpoint = `${visibleImages?.first}-${visibleImages?.last}:${boundary}`;
            if (checkpoint !== lastImageCheckpoint) {
                console.log(`[Runway model] ${page}: visible images ${visibleImages ? `${visibleImages.first}-${visibleImages.last}/${imageCount}` : 'unavailable'}; ${boundary ? `next checkpoint after image ${boundary} (${nextMid})` : 'mid-content checks complete; searching for footer_0'}`);
                lastImageCheckpoint = checkpoint;
            }
            // Preserve inspected screen positions when a swipe did not move the
            // gallery, even if Flutter has recreated the native element IDs.
            if (!fingerprint || fingerprint !== previousViewport) inspectedElements = new Set();
            previousViewport = fingerprint;
            // Inspect every debugger in this viewport, including a sticky footer.
            while (observed.size < required.length && inspections < sel.maxPlacementInspections &&
                await this._tapModelAdDebugger(inspectedElements, inspectedElements.size === 0)) {
                inspections++;
                let payload;
                this.validationProgress.stage = 'Clicking Copy and reading debugger JSON';
                try {
                    payload = await this.adReader.readAdDebugPayload(sel);
                    const label = `collection-model-details-${page}-debugger-read-${inspections}`;
                    await this._saveEvidence(label);
                    const runId = browser.__reportManager?.run?.runId;
                    if (runId) {
                        const directory = this._jsonLogDirectory();
                        fs.mkdirSync(directory, { recursive: true });
                        fs.writeFileSync(path.join(directory, `${label}.json`), JSON.stringify(payload, null, 2));
                    }
                }
                finally {
                    if (!await this.overlay.close(sel)) {
                        rm.createAdContext(`${page}:debugger-close-failure`).assert('debugger_closed', true, false, 'INTERACTION');
                        await this._saveEvidence('collection-model-details-close-failure');
                        this.validationProgress.stage = 'Closing ad debugger before JSON comparison';
                        throw new Error('Collection detail debugger did not close; stopping without scrolling');
                    }
                }
                this.validationProgress.stage = 'Comparing actual JSON with expected JSON';
                const type = payload.ctx_slot_type;
                if (!['mid_content', 'footer'].includes(type) || !payload.ctx_slot_name || !payload.adUnitId) {
                    const unreadable = rm.createAdContext(`${page}:json-read-failure`);
                    unreadable.assert('debugger_json_readable', true, false, 'DEBUG_INFO');
                    this._logJsonAssertions(unreadable, page, type, payload);
                    throw new Error('Ad debugger JSON is missing ctx_slot_type, ctx_slot_name or adUnitId; see debugger-read evidence. Stopping instead of reopening the icon');
                }
                console.log(`[Runway model] ${page}: captured ${payload.ctx_slot_name}; debugger closed; comparing JSON with expectations`);
                const name = payload.ctx_slot_name || payload.slot_name;
                const midIndex = type === 'mid_content' && typeof name === 'string'
                    ? name.match(/^mid_content_(\d+)$/) : null;
                let slot = type === 'footer' && name === 'footer_0' ? 'footer' : name;
                if (midIndex) {
                    if (midSlotMap.has(name)) {
                        console.log(`[Runway model] ${page}: ${name} already validated; skipping duplicate`);
                        continue;
                    }
                    if (midSlotMap.size >= 3) {
                        console.log(`[Runway model] ${page}: three distinct mid-content ads already validated; skipping ${name}`);
                        continue;
                    }
                    if (minimumMidContentCount > 0) {
                        slot = `mid_content_${midSlotMap.size}`;
                        if (!required.includes(slot)) {
                            // Gallery label totals can under-report visible content.
                            // Validate an additional distinct ad rather than discard it;
                            // never reduce the image-count-based minimum or exceed three.
                            required.splice(required.indexOf('footer'), 0, slot);
                            midContentCount++;
                            this._setPageCoverage(page, required);
                            console.log(`[Runway model] ${page}: additional distinct slot ${name} found; expanding JSON validation to ${midContentCount} mid-content ads (maximum three)`);
                        }
                        midSlotMap.set(name, slot);
                        console.log(`[Runway model] ${page}: validating distinct mid-content ad ${midSlotMap.size}/${midContentCount}; actual slot=${name}`);
                    }
                }
                if (!required.includes(slot)) {
                    this.validationProgress.unexpected.push(name || type);
                    const unexpected = rm.createAdContext(`${page}:unexpected:${name || type}`);
                    unexpected.assert('expected_slot', required.join(', '), name, 'COVERAGE');
                    this._logJsonAssertions(unexpected, page, type, payload);
                    failures.push(`Unexpected ${page} ad slot: ${name || type}`);
                    await this._saveEvidence(`collection-model-details-${page}-unexpected-slot`);
                    continue;
                }
                if (observed.has(slot)) continue;
                await this._compareModelAdPayload({ payload, page, slot, required, observed, failures });
                if (slot === 'footer') {
                    reachedFooter = true;
                    console.log(`[Runway model] ${page}: footer_0 JSON compared; stopping this page without further taps or scrolls`);
                    break;
                }
                if (type === 'mid_content' && midContentCount === 3 && required
                    .filter(expected => expected.startsWith('mid_content_')).every(expected => observed.has(expected))) {
                    console.log(`[Runway model] ${page}: three mid-content ads validated; scrolling to footer`);
                    forceMinorScroll = true;
                    break;
                }
            }
            if (reachedFooter || observed.size === required.length || inspections >= sel.maxPlacementInspections) break;
            this.validationProgress.stage = 'Scrolling to find remaining ads';
            unchangedScrolls = fingerprint && fingerprint === lastFingerprint ? unchangedScrolls + 1 : 0;
            lastFingerprint = fingerprint;
            if (unchangedScrolls >= 3) {
                await this._saveEvidence(`collection-model-details-${page}-scroll-stalled`);
                failures.push('Gallery stopped moving after three scrolls; required debugger slots remain unvalidated');
                break;
            }
            if (step > 0 && step % 10 === 0) {
                await this._saveEvidence(`collection-model-details-${page}-search-scroll-${step}`);
            }
            if (step < sel.maxPlacementScrolls) {
                if (this.pendingDebuggerRect && await this._alignVisibleDebugger()) continue;
                // Approach each 28-image boundary in small steps. With up to
                // four columns, twelve remaining images span about three rows;
                // a major swipe here could pass the inline debugger.
                const pendingMid = required.find(slot => slot.startsWith('mid_content_') && !observed.has(slot));
                const pendingBoundary = pendingMid ? (Number(pendingMid.split('_').at(-1)) + 1) * 28 : null;
                const approachingBoundary = pendingBoundary !== null &&
                    (!visibleImages || highestSeenImage >= pendingBoundary - 12);
                const checkingAdditionalMidAds = minimumMidContentCount > 0 && midSlotMap.size > 0 && midSlotMap.size < 3;
                const kind = forceMinorScroll || approachingBoundary || checkingAdditionalMidAds ? 'minor' : nextScrollKind;
                if (approachingBoundary) {
                    console.log(`[Runway model] ${page}: using minor scroll near image ${pendingBoundary}; checking ${pendingMid} before advancing`);
                }
                forceMinorScroll = false;
                console.log(`[Runway model] ${page}: searching for ${required.filter(type => !observed.has(type)).join(', ')}; downward ${kind} scroll ${step + 1}/${sel.maxPlacementScrolls}; checking debugger buttons after each swipe`);
                await this._scroll(kind);
                if (page === 'collection') nextScrollKind = kind === 'major' ? 'minor' : 'major';
            }
        }
        const missing = required.filter(type => !observed.has(type));
        if (missing.length) {
            logMissingJsonSlots({ page, slots: missing, outputDir: this._jsonLogDirectory() });
            await this._saveEvidence(`collection-model-details-${page}-missing-placement`);
            failures.push(`${reachedFooter ? 'Reached footer before validating required mid-content ads. ' : ''}Missing ${page} page ad placements: ${missing.join(', ')}`);
        }
        if (failures.length) {
            this.validationProgress.stage = 'Final ad validation summary';
            throw new Error([...new Set(failures)].join('\n'));
        }
        return { skipped: false, imageCount, midContentCount };
    }
}

module.exports = RunwayCollectionModelDetailsTemplate;
