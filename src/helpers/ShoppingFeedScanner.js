'use strict';

const { parseStringPromise } = require('xml2js');
const { boundsFrom } = require('./feed-snapshot-parser');

const DEFAULTS = {
    maxScrolls: 120,
    maxNoProgress: 6,
    scrollPauseMs: 1500,
    swipeDurationMs: 650,
    readRetries: 3,
    centerTolerancePx: 20,
    maxCenterAttempts: 6,
    targetAds: 10,
};

// Shared by Shopping discovery and the listing test. Configured slot examples
// are coverage requirements, never a reason to stop exploring the feed.
class ShoppingFeedScanner {
    constructor({ driver: session = global.driver, adReader, selectors, options = {}, onCapture, onViewport, onBeforeOpen }) {
        this.driver = session;
        this.adReader = adReader;
        this.selectors = selectors;
        const env = {};
        if (process.env.SHOPPING_MAX_SCROLLS) env.maxScrolls = Number(process.env.SHOPPING_MAX_SCROLLS);
        if (process.env.SHOPPING_TARGET_ADS) env.targetAds = Number(process.env.SHOPPING_TARGET_ADS);
        this.options = { ...DEFAULTS, ...selectors.feedScanOptions, ...env, ...options };
        for (const [key, value] of Object.entries(this.options)) {
            if (key === 'targetAds' && value === null) continue;
            if (!Number.isInteger(value) || value <= 0) throw new Error(`Shopping ${key} must be a positive integer`);
        }
        this.onCapture = onCapture || (async () => {});
        this.onViewport = onViewport || (async () => {});
        this.onBeforeOpen = onBeforeOpen || (async () => {});
        this.result = {
            captures: [], scrolls: 0, duplicates: 0, unreadableAds: [],
            stopReason: null, complete: false,
            centeredTaps: [], centeringFailures: [], centeringRecoveries: [],
            targetAds: this.options.targetAds,
        };
    }

    static async snapshot(source, height) {
        const parsed = await parseStringPromise(source, { explicitArray: false });
        const rows = new Set();
        let loading = false;
        function walk(node) {
            if (!node || typeof node !== 'object') return;
            const attrs = node.$ || {};
            const rect = boundsFrom(attrs);
            const type = attrs.type || attrs.class || '';
            const name = attrs.name || attrs['content-desc'] || attrs.text || attrs.label || '';
            if (attrs.visible !== 'false' && attrs.displayed !== 'false' && rect &&
                rect.width > 0 && rect.height > 0 && rect.y > height * 0.12 && rect.y < height * 0.87) {
                if (/ProgressIndicator|ProgressBar/.test(type) || /^loading/i.test(name)) loading = true;
                if (name && !/^(Ad debug|ADVERTISEMENT.*|Copy debug.*|Close)$/.test(name)) {
                    rows.add(`${type}:${name}:${Math.round(rect.x / 5)}:${Math.round(rect.y / 5)}:${Math.round(rect.height / 5)}`);
                }
            }
            for (const [key, value] of Object.entries(node)) {
                if (key === '$') continue;
                if (Array.isArray(value)) value.forEach(walk);
                else walk(value);
            }
        }
        walk(parsed);
        return { fingerprint: rows.size ? [...rows].sort().join('|') : null, loading };
    }

    async _buttons(height) {
        const buttons = [];
        for (const element of await this.driver.$$(this.selectors.adDebugButton)) {
            const rect = await this.driver.getElementRect(element.elementId).catch(() => null);
            if (rect && rect.y > height * 0.12 && rect.y < height * 0.85 && rect.x >= 0) {
                buttons.push({ element, rect });
            }
        }
        return buttons.sort((a, b) => a.rect.y - b.rect.y);
    }

    async _centerButton(button, width, height) {
        const targetY = height / 2;
        let expectedY = button.rect.y + button.rect.height / 2;
        let previous = null;
        let unchanged = 0;
        this._lastCenterFailure = { targetY, reason: 'button_disappeared' };
        for (let attempt = 0; attempt <= this.options.maxCenterAttempts; attempt++) {
            const candidates = await this._buttons(height);
            // Prefer the same native element, then the closest predicted new
            // position when Flutter has rebuilt the accessibility elements.
            const current = candidates.find(b => b.element.elementId === button.element.elementId)
                || candidates.sort((a, b) => Math.abs(a.rect.y + a.rect.height / 2 - expectedY)
                    - Math.abs(b.rect.y + b.rect.height / 2 - expectedY))[0];
            if (!current) {
                this._lastCenterFailure.reason = 'button_disappeared';
                return null;
            }
            const centerY = current.rect.y + current.rect.height / 2;
            const errorPx = Math.abs(centerY - targetY);
            this._lastCenterFailure = { targetY, lastCenterY: centerY, errorPx,
                elementId: current.element.elementId, reason: 'positioning_limit' };
            if (errorPx <= this.options.centerTolerancePx) return { ...current, centerY, targetY, errorPx };
            unchanged = previous !== null && Math.abs(centerY - previous) < 3 ? unchanged + 1 : 0;
            if (unchanged >= 2) { this._lastCenterFailure.reason = 'no_movement'; break; }
            if (attempt === this.options.maxCenterAttempts) break;
            if (this.result.scrolls >= this.options.maxScrolls) { this._lastCenterFailure.reason = 'scroll_budget'; break; }
            // Positive delta moves content down; negative moves it up. Keep
            // corrective drags inside the feed and measure again after settling.
            const delta = Math.max(-height * 0.22, Math.min(height * 0.22, targetY - centerY));
            const startY = Math.round(height * (delta > 0 ? 0.30 : 0.70));
            // Native ad WebViews occupy almost the full width and can swallow
            // drags. Use the narrow outer gutter to move the parent feed.
            const x = unchanged % 2 ? 5 : width - 5;
            console.log(`  [Shopping] Centering Ad Debug: y=${Math.round(centerY)}, target=${Math.round(targetY)}, shift=${Math.round(delta)}`);
            await this.driver.action('pointer')
                .move({ x, y: startY })
                .down().pause(120)
                .move({ x, y: Math.round(startY + delta), duration: this.options.swipeDurationMs })
                .up().perform();
            this.result.scrolls++;
            await this.driver.pause(this.options.scrollPauseMs);
            previous = centerY;
            expectedY = centerY + delta;
            button = current;
        }
        return null;
    }

    async _read(button, width, height, seen) {
        const elementIds = new Set([button.element.elementId]);
        let centeringFailure = null;
        for (let attempt = 0; attempt < this.options.readRetries; attempt++) {
            // Center again on every retry: closing the overlay may move the feed.
            const current = await this._centerButton(button, width, height);
            if (!current) {
                if (this._lastCenterFailure.elementId) elementIds.add(this._lastCenterFailure.elementId);
                centeringFailure = { scroll: this.result.scrolls, y: button.rect.y, ...this._lastCenterFailure };
                console.warn(`  [Shopping] Ad Debug centering attempt ${attempt + 1}/${this.options.readRetries} failed: ` +
                    `${centeringFailure.reason}; skipping off-center tap`);
                await this.driver.pause(this.options.scrollPauseMs);
                continue;
            }
            centeringFailure = null;
            elementIds.add(current.element.elementId);
            button = current;
            let payload;
            try {
                const positioning = { buttonCenterY: current.centerY, targetY: current.targetY, errorPx: current.errorPx };
                await this.onBeforeOpen(positioning);
                // The callback can capture diagnostics; refresh the rect once
                // more so rendering during that capture cannot cause an edge tap.
                const rect = await this.driver.getElementRect(current.element.elementId).catch(() => null);
                if (!rect) continue;
                const centerY = rect.y + rect.height / 2;
                if (Math.abs(centerY - current.targetY) > this.options.centerTolerancePx) continue;
                console.log(`  [Shopping] Opening centered Ad Debug at y=${Math.round(centerY)} (target=${Math.round(current.targetY)})`);
                await current.element.click();
                this.result.centeredTaps.push({ ...positioning, buttonCenterY: centerY, errorPx: Math.abs(centerY - current.targetY) });
                payload = await this.adReader.readAdDebugPayload(this.selectors);
                const slot = payload.ctx_slot_name || payload.slot_name;
                if (slot) {
                    // Only a readable payload from the same native button can
                    // resolve an earlier miss; another ad must not hide it.
                    this.result.centeringFailures = this.result.centeringFailures.filter(failure => {
                        if (!failure.elementIds.includes(current.element.elementId)) return true;
                        this.result.centeringRecoveries.push({ ...failure, slot, recoveredAtScroll: this.result.scrolls });
                        console.log(`  [Shopping] Recovered Ad Debug centering for ${slot}`);
                        return false;
                    });
                    if (seen.has(slot)) {
                        this.result.duplicates++;
                        console.log(`  [Shopping] Repeated ${slot}; continuing down the feed`);
                    } else {
                        seen.add(slot);
                        this.result.captures.push(payload);
                        await this.onCapture(payload, { slot, index: seen.size, scrolls: this.result.scrolls });
                    }
                    return true;
                }
            } finally {
                await this.adReader.closeAdDebugOverlay(this.selectors);
                const overlay = await this.driver.$(this.selectors.adDebugInfoHeader);
                if (await overlay.isExisting()) throw new Error('Shopping ad overlay did not close; refusing to scroll the overlay');
            }
            await this.driver.pause(this.options.scrollPauseMs);
        }
        if (centeringFailure) {
            const previous = this.result.centeringFailures.find(failure => failure.elementIds.some(id => elementIds.has(id)));
            const failure = { ...centeringFailure, elementIds: [...elementIds] };
            if (previous) {
                failure.elementIds = [...new Set([...previous.elementIds, ...elementIds])];
                Object.assign(previous, failure);
            } else this.result.centeringFailures.push(failure);
            console.warn(`  [Shopping] Ad Debug remains uncentered after ${this.options.readRetries} attempts: ${failure.reason}`);
            return false;
        }
        this.result.unreadableAds.push({ scroll: this.result.scrolls, y: button.rect.y });
        console.warn(`  [Shopping] Could not read ad at scroll ${this.result.scrolls}; continuing scan`);
        return false;
    }

    async _swipe(width, height, stalled) {
        // Use the outer feed, above the tab bar. Alternate lanes when progress
        // stalls so a product carousel or video cannot absorb every gesture.
        const x = stalled % 2 ? 5 : width - 5;
        await this.driver.action('pointer')
            .move({ x, y: Math.round(height * 0.78) })
            .down().pause(120)
            .move({ x, y: Math.round(height * 0.35), duration: this.options.swipeDurationMs })
            .up().perform();
        this.result.scrolls++;
        await this.driver.pause(this.options.scrollPauseMs);
    }

    async scan() {
        const { width, height } = await this.driver.getWindowSize();
        const seen = new Set();
        const inspected = new Set();
        let stalled = 0;
        while (true) {
            const source = await this.driver.getPageSource();
            const before = await ShoppingFeedScanner.snapshot(source, height);
            // This cache avoids reopening the same unchanged viewport after an
            // overlay closes. Only GAM slot names determine unique ad counts.
            if (!before.fingerprint || !inspected.has(before.fingerprint)) {
                let allRead = true;
                for (const button of await this._buttons(height)) {
                    if (!await this._read(button, width, height, seen)) allRead = false;
                    if (this.options.targetAds && seen.size >= this.options.targetAds) {
                        this.result.stopReason = 'target_reached';
                        return this.result;
                    }
                }
                // A transient positioning/read miss must not prevent a retry
                // when the same viewport is encountered again.
                if (before.fingerprint && allRead) inspected.add(before.fingerprint);
            }
            if (this.result.scrolls >= this.options.maxScrolls) {
                this.result.stopReason = 'max_scrolls';
                return this.result;
            }
            // Compare actual feed content immediately before/after the swipe;
            // overlay animations and ad refreshes must not count as scrolling.
            const baseline = await ShoppingFeedScanner.snapshot(await this.driver.getPageSource(), height);
            await this._swipe(width, height, stalled);
            const afterSource = await this.driver.getPageSource();
            const after = await ShoppingFeedScanner.snapshot(afterSource, height);
            const moved = baseline.fingerprint && after.fingerprint && baseline.fingerprint !== after.fingerprint;
            stalled = !baseline.loading && !after.loading && baseline.fingerprint && after.fingerprint && !moved
                ? stalled + 1 : 0;
            console.log(`  [Shopping] Scroll ${this.result.scrolls}/${this.options.maxScrolls}: ` +
                `${seen.size} unique ads, moved=${Boolean(moved)}, unchanged=${stalled}`);
            await this.onViewport(afterSource, this.result);
            if (stalled >= this.options.maxNoProgress) {
                this.result.stopReason = 'feed_end';
                this.result.complete = true;
                return this.result;
            }
        }
    }
}

module.exports = ShoppingFeedScanner;
