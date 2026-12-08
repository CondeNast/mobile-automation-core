'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseStringPromise } = require('xml2js');
const ModelTemplate = require('./RunwayCollectionModelDetailsTemplate');
const CollectionTemplate = require('./RunwayCollectionTemplate');
const GalleryValidator = require('../validators/RunwayGalleryAdValidator');
const { readGalleryLayout } = require('../helpers/RunwayGalleryLayout');
const { logJsonValidation, logJsonPhase, logMissingJsonSlots } = require('../reporting/JsonValidationLogger');
const { recordSessionFailure, isSessionUnavailable, isTransportTimeout, isConnectionRefused } = require('../helpers/SessionHealth');

class RunwayGalleryTemplate extends ModelTemplate {
    async _firstRunwayModel() {
        for (const image of await $$(this.config.selectors.runwayModelSelector)) {
            if (!await image.isDisplayed()) continue;
            const label = await image.getAttribute('name');
            if (typeof label === 'string' && label.includes(',')) return { image, label };
        }
        return null;
    }

    async navigate() {
        const sel = this.config.selectors;
        const runway = await $(sel.runwayTab);
        await runway.waitForDisplayed({ timeout: 30000 });
        await runway.click();
        await this._dismissImageArchivePopup();
        let model = await this._firstRunwayModel();
        if (!model) {
            // Some builds expose model cards only in the Collections listing.
            await CollectionTemplate.prototype.navigate.call(this);
            for (let scroll = 0; scroll <= sel.navigationScrolls; scroll++) {
                model = await this._firstRunwayModel();
                if (model) break;
                if (scroll < sel.navigationScrolls) await this._scroll('minor');
            }
        }
        if (!model) throw new Error('No model collection image found from Runway');
        this.selectedCollectionLabel = model.label;
        this.collectionTitle = model.label.split(',')[0].trim();
        console.log(`[Runway gallery] Opening ${model.label}`);
        await model.image.click();
        await $(sel.collectionTabSelector).waitForDisplayed({ timeout: 30000 });
        if (!await this.selectTab(sel.sourceTab)) throw new Error(`Selected model has no ${sel.sourceTab} tab`);
        let galleryImage;
        await driver.waitUntil(async () => {
            for (const image of await $$(sel.modelImageSelector)) {
                if (!await image.isDisplayed()) continue;
                const label = await image.getAttribute('label');
                if (typeof label === 'string' && /\b(?:LOOK|DETAILS?)\s+\d+\s*\/\s*\d+/i.test(label) &&
                    !/ADVERTISEMENT|TRENDING NOW/i.test(label)) { galleryImage = image; return true; }
            }
            return false;
        }, { timeout: 30000, interval: 500, timeoutMsg: `No model image appeared on the ${sel.sourceTab} tab` });
        await galleryImage.click();
        await this.validateAppFunctionality();
        await this._saveEvidence('runway-gallery-entry');
    }

    async _galleryState() {
        if (typeof driver.getPageSource === 'function') {
            const slides = await readGalleryLayout(await driver.getPageSource());
            if (slides.length) return { ...slides[0], visibleSlides: slides,
                layoutKey: JSON.stringify(slides.map(slide => [slide.index, slide.isAd, slide.rect, slide.debuggerVisible, slide.debuggerRect])) };
            return null;
        }
        for (const slide of await $$(this.config.selectors.gallerySlideSelector)) {
            if (!await slide.isDisplayed()) continue;
            const label = await slide.getAttribute('label');
            const match = typeof label === 'string' && label.match(/\b(?:LOOK|DETAILS?)\s+(\d+)\s*\/\s*(\d+)/i);
            if (!match) continue;
            const index = Number(match[1]);
            const total = Number(match[2]);
            if (index > 0 && index <= total) return { index, total, label, isAd: /ADVERTISEMENT/i.test(label) };
        }
        return null;
    }

    async validateAppFunctionality() {
        await driver.waitUntil(async () => Boolean(await this._galleryState()), {
            timeout: 30000, interval: 500, timeoutMsg: 'Full-screen Runway gallery did not expose a visible LOOK/DETAILS slide',
        });
    }

    async _galleryViewport() {
        const window = await driver.getWindowSize();
        const tree = await parseStringPromise(await driver.getPageSource());
        const frames = [];
        const walk = node => {
            if (!node || typeof node !== 'object') return;
            const attrs = node.$;
            if (attrs?.name === 'refresh_indicator') {
                const rect = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(attrs[key])]));
                if (Object.values(rect).every(Number.isFinite) && Math.abs(rect.width - window.width) <= 1 &&
                    rect.height > window.height * 0.3 && rect.x >= 0 && rect.y >= 0 &&
                    rect.x + rect.width <= window.width + 1 && rect.y + rect.height <= window.height + 1) frames.push(rect);
            }
            for (const [key, value] of Object.entries(node)) {
                if (key !== '$') (Array.isArray(value) ? value : [value]).forEach(walk);
            }
        };
        walk(tree);
        const unique = [...new Map(frames.map(rect => [JSON.stringify(rect), rect])).values()];
        if (unique.length !== 1) throw new Error('Cannot identify a unique gallery content viewport for swiping');
        return unique[0];
    }

    async _swipeGallery(axis = this.config.selectors.swipe.axis) {
        await this.overlay.assertClosed(this.config.selectors);
        const viewport = await this._galleryViewport();
        const swipe = this.config.selectors.swipe;
        const point = (x, y) => ({ x: Math.round(viewport.x + viewport.width * x), y: Math.round(viewport.y + viewport.height * y) });
        const start = axis === 'vertical' ? point(swipe.x, swipe.startY) : point(swipe.startX, swipe.y);
        const end = axis === 'vertical' ? point(swipe.x, swipe.endY) : point(swipe.endX, swipe.y);
        console.log(`[Runway gallery] ${axis} swipe inside gallery content: ${JSON.stringify({ start, end })}`);
        await driver.action('pointer').move(start)
            .down().pause(100)
            .move(end, swipe.durationMs)
            .pause(200).up().perform();
        await driver.pause(swipe.settleMs);
    }

    async _advanceGallery(before) {
        const settings = this.config.selectors.swipe;
        const preferred = this.gallerySwipeAxis || settings.axis;
        const fallback = preferred === settings.axis ? settings.fallbackAxis : settings.axis;
        for (const axis of [...new Set([preferred, fallback].filter(Boolean))]) {
            await this._swipeGallery(axis);
            let next;
            const timeoutMsg = `Gallery position unchanged after ${axis} swipe`;
            try {
                await driver.waitUntil(async () => {
                    next = await this._galleryState();
                    return next && (next.index !== before.index || next.isAd !== before.isAd ||
                        (next.layoutKey && before.layoutKey && next.layoutKey !== before.layoutKey));
                }, { timeout: settings.progressTimeoutMs, interval: 400, timeoutMsg });
            } catch (error) {
                if (isSessionUnavailable(error) || isTransportTimeout(error) || isConnectionRefused(error) ||
                    !String(error.message).includes(timeoutMsg)) throw error;
                console.log(`[Runway gallery] ${axis} swipe did not move slide ${before.index}; trying the configured alternate axis`);
                await this._saveEvidence(`runway-gallery-slide-${before.index}-${axis}-no-progress`);
                continue;
            }
            if (!next) throw new Error('Gallery position became unreadable after swiping');
            if (next.index < before.index) throw new Error(`Gallery moved backwards from slide ${before.index} to ${next.index} after ${axis} swipe`);
            this.gallerySwipeAxis = axis;
            console.log(`[Runway gallery] Verified ${axis} navigation: ${before.index}/${before.total} -> ${next.index}/${next.total}; ${next.index === before.index ? 'content moved within the image; ' : ''}inspecting before another swipe`);
            return true;
        }
        return false;
    }

    async _revealGalleryDebugger(target, rect) {
        await this.overlay.assertClosed(this.config.selectors);
        const viewport = await this._galleryViewport();
        const current = await this._galleryState();
        if (!current) throw new Error('Gallery disappeared while revealing its debugger');
        const visible = current.visibleSlides || [current];
        const item = visible.find(slide => slide.index === target.index);
        // The ad header precedes the photo in a merged ADVERTISEMENT/LOOK
        // item. If the photo is visible but its debugger has zero bounds, the
        // header was scrolled above the viewport. Never guess a tap there.
        let moveContentDown = item || current.index > target.index;
        if (rect && rect.height > 0) moveContentDown = rect.y < viewport.y + viewport.height * 0.3;
        const x = Math.round(viewport.x + viewport.width * 0.5);
        const startY = Math.round(viewport.y + viewport.height * 0.5);
        const endY = Math.round(startY + viewport.height * (moveContentDown ? 0.18 : -0.18));
        console.log(`[Runway gallery] Revealing debugger for LOOK ${target.index}: bounded adjustment toward ${moveContentDown ? 'earlier content (ad header above photo)' : 'later content'}`);
        await driver.action('pointer').move({ x, y: startY }).down().pause(100)
            .move({ x, y: endY }, 900).pause(200).up().perform();
        await driver.pause(700);
    }

    async _tapGalleryDebugger(state) {
        if (state.isFooter && !state.isInlineAd) return false;
        const sel = this.config.selectors;
        const attempts = state.isAd ? (sel.maxDebuggerRevealAdjustments ?? 8) + 1 : 1;
        for (let attempt = 0; attempt < attempts; attempt++) {
            let outside;
            const tapped = await this.adReader.tapVisibleAdDebugButton(sel, new Set(), {
                galleryIndex: state.index,
                onOutsideViewport: rect => { outside = rect; },
                beforeTap: () => this._saveEvidence(`runway-gallery-slide-${state.index}-before-debugger`),
            });
            if (tapped) return true;
            if (state.isAd && attempt + 1 < attempts) {
                await this._saveEvidence(`runway-gallery-slide-${state.index}-reveal-${attempt + 1}`);
                await this._revealGalleryDebugger(state, outside);
            }
        }
        if (state.isAd) throw new Error(`Gallery ad for LOOK ${state.index}/${state.total} could not expose a safe debugger after ${attempts - 1} local reveal adjustments`);
        return false;
    }

    async validateAdFunctionality() {
        const sel = this.config.selectors;
        const rm = browser.__reportManager;
        const required = Array.from({ length: sel.minAds }, (_, index) => `ad_${index + 1}`);
        const observed = new Set();
        const validatedSlides = new Set();
        const seenImages = new Set();
        const missingIntervals = new Set();
        const failures = [];
        const results = [];
        let lastPosition;
        let unchanged = 0;
        let targetAds = sel.maxAds;
        let plannedImageTotal;
        let reachedFooter = false;
        const recordCheckpoints = async (atFinalModel = false) => {
            const dueBefore = Math.min(targetAds, Math.floor((seenImages.size - 1) / sel.adIntervalImages));
            // Native LOOK ordinals, not transient photo/bookmark visibility,
            // decide placement. Do not flag a missing native ad from a preview
            // crop; its verified header position and final coverage decide that.
            for (let ordinal = 1; plannedImageTotal === undefined && ordinal <= dueBefore; ordinal++) {
                if (observed.size < ordinal && !missingIntervals.has(ordinal)) {
                    missingIntervals.add(ordinal);
                    const reason = `Missing gallery ad after model image ${ordinal * sel.adIntervalImages}; another model image was reached first`;
                    failures.push(reason);
                    console.log(`[Runway gallery] [FAIL] ${reason}`);
                    await this._saveEvidence(`runway-gallery-missing-ad-after-image-${ordinal * sel.adIntervalImages}`);
                }
            }
            const expected = Math.min(targetAds, Math.floor((seenImages.size - (atFinalModel ? 1 : 0)) / sel.adIntervalImages));
            for (let ordinal = 1; ordinal <= expected; ordinal++) {
                if (!required.includes(`ad_${ordinal}`)) required.push(`ad_${ordinal}`);
            }
            this._setPageCoverage('gallery', required);
            console.log(`[Runway gallery] Model image count ${seenImages.size}; ad checkpoint interval=${sel.adIntervalImages}; required ads=${expected}`);
        };
        this._setPageCoverage('gallery', required);
        logJsonPhase({ page: 'gallery', status: 'START', message: this.selectedCollectionLabel, outputDir: this._jsonLogDirectory() });
        try {
            for (let swipe = 0; swipe <= sel.maxGallerySwipes; swipe++) {
                await this.overlay.assertClosed(sel);
                await this.validateAppFunctionality();
                const viewportState = await this._galleryState();
                if (!viewportState) throw new Error('Gallery slide position disappeared before ad inspection');
                const hasNativeImageOrdinals = viewportState.hasModelImage || viewportState.isInlineAd ||
                    viewportState.visibleSlides?.some(slide => slide.hasModelImage || slide.isInlineAd);
                if (sel.adIntervalImages && hasNativeImageOrdinals && plannedImageTotal === undefined) {
                    plannedImageTotal = viewportState.total;
                    targetAds = Math.min(sel.maxAds, Math.max(sel.minAds,
                        Math.floor((plannedImageTotal - 1) / sel.adIntervalImages)));
                    required.splice(0, required.length, ...Array.from({ length: targetAds }, (_, index) => `ad_${index + 1}`));
                    this._setPageCoverage('gallery', required);
                    console.log(`[Runway gallery] ${plannedImageTotal} total model images; validate ${targetAds} inline ads, then stop at footer (hard cutoff ${sel.maxAds})`);
                }
                const visible = viewportState.visibleSlides || [viewportState];
                const footerVisible = visible.some(slide => slide.isFooter);
                const pendingInline = observed.size < targetAds && visible.find(slide =>
                    slide.isAd && (!slide.isFooter || slide.isInlineAd) && !validatedSlides.has(slide.index));
                if (footerVisible && !pendingInline) {
                    reachedFooter = true;
                    console.log(`[Runway gallery] Footer reached; stopping without opening its debugger (${observed.size}/${targetAds} inline ads compared)`);
                    break;
                }
                const state = pendingInline || viewportState;
                if (sel.adIntervalImages && (state.hasModelImage || state.isInlineAd)) {
                    const through = state.isAd && !validatedSlides.has(state.index) ? state.index - 1 : state.index;
                    const previousCount = seenImages.size;
                    for (let index = 1; index <= through; index++) seenImages.add(index);
                    if (seenImages.size !== previousCount) await recordCheckpoints(through === state.total);
                }
                const position = `${state.index}/${state.total}`;
                console.log(`[Runway gallery] Slide ${position}; ${seenImages.size} model images counted; ${observed.size}/${targetAds} ads validated`);
                const positionKey = viewportState.layoutKey || `${position}:${state.isAd ? 'ad' : 'image'}`;
                unchanged = positionKey === lastPosition ? unchanged + 1 : 0;
                if (unchanged >= 3) throw new Error(`Gallery did not advance after three verified navigation attempts at slide ${position}; neither configured swipe axis moved the gallery`);
                lastPosition = positionKey;
                if (observed.size < targetAds && !validatedSlides.has(state.index) && await this._tapGalleryDebugger(state)) {
                    let payload;
                    try {
                        payload = await this.adReader.readAdDebugPayload(sel);
                        await this._saveEvidence(`runway-gallery-slide-${state.index}-debugger`);
                        const directory = this._jsonLogDirectory();
                        if (directory) fs.writeFileSync(path.join(directory, `runway-gallery-slide-${state.index}-actual.json`), JSON.stringify(payload, null, 2));
                    } finally {
                        if (!await this.overlay.close(sel)) throw new Error('Gallery debugger did not close; refusing to swipe');
                    }
                    if (!payload?.adUnitId || !payload.ctx_slot_type || !payload.ctx_slot_name) throw new Error('Copied gallery debugger payload is missing ad unit or slot identity');
                    const slot = `ad_${observed.size + 1}`;
                    if (!required.includes(slot)) required.push(slot);
                    const ctx = rm.createAdContext(`gallery:${slot}`, `Gallery ad ${observed.size + 1} — slide ${position} (${payload.ctx_slot_name})`);
                    ctx.assert('slot_presence', true, true, 'CONTEXTUAL');
                    ctx.assert('slot_type', true, typeof payload.ctx_slot_type === 'string' && payload.ctx_slot_type.length > 0, 'CONTEXTUAL');
                    ctx.assert('slot_name_contains', true, new RegExp(`^${payload.ctx_slot_type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+$`).test(payload.ctx_slot_name), 'CONTEXTUAL');
                    GalleryValidator.validate({ payload, config: this.config, ctx, contentIdentity: this.contentIdentity });
                    if (!this.contentIdentity) this.contentIdentity = { ctx_page_slug: payload.ctx_page_slug, cnt_copilotid: payload.cnt_copilotid };
                    if (sel.adIntervalImages) {
                        const expectedAfterImage = (observed.size + 1) * sel.adIntervalImages;
                        // A native ADVERTISEMENT/LOOK N header is before model
                        // image N, regardless of which neighbouring photos are
                        // mounted or partly visible. LOOK 4 therefore follows
                        // image 3; LOOK 31 follows image 30.
                        const actualAfterImage = state.isInlineAd ? state.index - 1 : seenImages.size;
                        ctx.assert('gallery_ad_after_image', expectedAfterImage, actualAfterImage, 'PLACEMENT');
                        console.log(`[Runway gallery] Ad ${observed.size + 1} checkpoint: after model image ${actualAfterImage}; expected after ${expectedAfterImage}`);
                    }
                    logJsonValidation({ ctx, payload, expectedFile: sel.validationFile, outputDir: this._jsonLogDirectory() });
                    results.push(`${ctx.passed() ? 'PASS' : 'FAIL'}: ${ctx.displayName}`);
                    if (!ctx.passed()) failures.push(`${slot}: ${ctx.failures().join(', ')}`);
                    validatedSlides.add(state.index);
                    observed.add(slot);
                    this.observedPlacements.add(`gallery:${slot}`);
                    this._setPageCoverage('gallery', required);
                } else if (sel.adIntervalImages && !state.hasModelImage && !state.isAd && !validatedSlides.has(state.index) && !seenImages.has(state.index)) {
                    seenImages.add(state.index);
                    await recordCheckpoints();
                }
                if (footerVisible) {
                    reachedFooter = true;
                    console.log(`[Runway gallery] Footer reached after the last visible inline ad; stopping without opening the footer debugger`);
                    break;
                }
                if (observed.size >= sel.maxAds || (state.index === state.total && observed.size >= required.length)) break;
                if (swipe === sel.maxGallerySwipes) throw new Error(`Gallery swipe limit ${sel.maxGallerySwipes} reached before its final slide or ad cap`);
                const beforeScroll = await this._galleryState() || viewportState;
                const advanced = await this._advanceGallery(beforeScroll);
                if (!advanced && state.index === state.total) break;
            }
            const missing = required.filter(slot => !observed.has(slot));
            if (missing.length) {
                logMissingJsonSlots({ page: 'gallery', slots: missing, outputDir: this._jsonLogDirectory() });
                failures.push(`${reachedFooter ? 'Reached footer. ' : ''}Required gallery ads not found: ${missing.join(', ')}`);
            }
            if (failures.length) throw new Error(failures.join('\n'));
            logJsonPhase({ page: 'gallery', status: 'COMPLETE', message: `${observed.size} gallery ad(s) compared`, outputDir: this._jsonLogDirectory() });
            return { adsValidated: observed.size, modelImagesCounted: seenImages.size, totalImages: plannedImageTotal, targetAds, reachedFooter };
        } catch (error) {
            recordSessionFailure(browser, error);
            await this._saveEvidence('runway-gallery-validation-failure');
            const failure = new Error(`Runway gallery ad validation FAILED\nModel: ${this.selectedCollectionLabel || 'unknown'}\n${results.join('\n')}\nReason: ${error.message}\nField-by-field results: ${path.join(this._jsonLogDirectory() || 'reports', 'json-validation.log')}`);
            failure.name = 'AdValidationError';
            if (error.stack) failure.stack += `\nUnderlying error:\n${error.stack}`;
            logJsonPhase({ page: 'gallery', status: 'ERROR', message: failure.message, outputDir: this._jsonLogDirectory() });
            throw failure;
        }
    }
}

module.exports = RunwayGalleryTemplate;
