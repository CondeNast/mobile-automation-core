'use strict';

const BaseTemplate = require('../core/BaseTemplate');

/**
 * Validates components that open a single detail page with one ad slot
 * (Article Detail, Gallery, Live Blog, Runway Show Detail, Brand Profile, Guide Detail).
 *
 * navigate():              tap into a content item from the current feed screen
 * validateAppFunctionality(): verify the detail screen is visible
 * validateAdFunctionality():  scroll to ad slot(s) and assert the GAM payload
 *
 * Required selectors (in app.<platform>.json under templates.<componentKey>):
 *   contentItemSelector      — taps the first visible article/gallery/etc. in the feed
 *   screenPresenceSelector   — element that confirms the detail screen loaded
 *   adDebugButton            — the per-slot debug icon
 *   advertisementLabel       — ADVERTISEMENT disclosure label (for viewport centering)
 *   adDebugJsonText          — StaticText / TextView holding the JSON payload (iOS)
 *   adDebugInfoHeader        — "AD DEBUG INFO" header (iOS fallback)
 *   closeOverlayButton       — closes the debug overlay
 *   adSlotInstances          — populated per platform via discovery (null → helpful error)
 *
 * All selectors may be null if discovery has not been run yet. When null, the
 * corresponding step is skipped with a clear console warning rather than a
 * generic crash, so other configured steps still run.
 */
class DetailPanelTemplate extends BaseTemplate {

    /**
     * Navigates from whatever listing screen is currently active into a single
     * content item that exercises this component's detail page.
     *
     * If selectors.sourceNavTab is set, taps that tab first.
     * Then scrolls to find selectors.contentItemSelector and taps it.
     * Skips with a warning when contentItemSelector is not yet configured.
     */
    async navigate() {
        const { selectors, displayName, componentKey, appName, platform } = this.config;

        const sourceTab = selectors.sourceNavTab;
        if (sourceTab) {
            try {
                const el = await $(sourceTab);
                if (await el.isExisting().catch(() => false)) {
                    await el.click();
                    await driver.pause(3000);
                }
            } catch (_) {}
        }

        const contentItemSel = selectors.contentItemSelector;
        if (!contentItemSel) {
            console.warn(
                `[${displayName}] contentItemSelector not configured — cannot navigate to detail screen.\n` +
                `  Add it to apps/${appName}/config/app.${platform}.json under templates.${componentKey}.contentItemSelector\n` +
                `  Run: npm run discover:${platform}:screen -- --screen ${componentKey}`
            );
            return;
        }

        await this._tapContentItem(contentItemSel, displayName);
        await driver.pause(4000);
    }

    /**
     * Asserts that the detail screen is visible after navigate().
     * Uses selectors.screenPresenceSelector — skips with warning when not configured.
     */
    async validateAppFunctionality() {
        const { selectors, displayName, componentKey, appName, platform } = this.config;
        const screenSel = selectors.screenPresenceSelector;

        if (!screenSel) {
            console.warn(
                `[${displayName}] screenPresenceSelector not configured — skipping app functionality check.\n` +
                `  Add it to apps/${appName}/config/app.${platform}.json under templates.${componentKey}.screenPresenceSelector`
            );
            return;
        }

        const visible = await $(screenSel).isExisting().catch(() => false);
        expect(visible)
            .withContext(
                `[${displayName}] Expected detail screen to be visible (selector: ${screenSel}). ` +
                `This may indicate a navigation error or app crash.`
            )
            .toBe(true);
    }

    /**
     * Scrolls the detail page to find each expected ad slot, taps its debug button,
     * reads and asserts the GAM payload, then advances to the next slot.
     *
     * Throws a descriptive error when adSlotInstances or adDebugButton are not yet
     * configured, directing the developer to the correct discovery command.
     */
    async validateAdFunctionality() {
        const {
            selectors, adSlotInstances, adSlotType,
            expectedCnsVersion, ctx_template, channel,
            displayName, platform, componentKey, appName,
        } = this.config;

        if (!adSlotInstances) {
            throw new Error(
                `[${displayName}] adSlotInstances is not set for ${componentKey}.\n` +
                `  Run: npm run discover:${platform}:screen -- --screen ${componentKey}\n` +
                `  Then add the slot list to apps/${appName}/config/app.${platform}.json ` +
                `under templates.${componentKey}.adSlotInstances`
            );
        }

        if (adSlotInstances.length === 0) {
            // Intentionally zero slots — nothing to validate
            console.log(`  [${displayName}] adSlotInstances is empty — no ad slots expected on this screen.`);
            return;
        }

        if (!selectors || !selectors.adDebugButton) {
            throw new Error(
                `[${displayName}] adDebugButton selector is not configured for ${componentKey}.\n` +
                `  Run: npm run discover:${platform}:screen -- --screen ${componentKey}\n` +
                `  Then add selectors to apps/${appName}/config/app.${platform}.json ` +
                `under templates.${componentKey}`
            );
        }

        // Scroll to top of the detail page and wait for ad creatives to load
        const scrollResetSel = selectors.homeTabForScrollReset || this.config.navigation.homeTab;
        await this.gestures.scrollToTop(scrollResetSel);
        await driver.pause(8000);

        const foundSlots = [];

        for (let i = 0; i < adSlotInstances.length; i++) {
            const expectedSlot = adSlotInstances[i];
            let tapped = false;
            let payload = {};

            // Allow up to 4 skips per slot to bypass non-targeted panels
            for (let skip = 0; skip <= 4; skip++) {
                const isFirstEver = i === 0 && skip === 0;
                tapped = isFirstEver
                    ? await this.adReader.tapAdDebugButton(selectors)
                    : await this.adReader.tapNextAdDebugButton(selectors);

                if (!tapped) break;

                payload = await this.adReader.readAdDebugPayload(selectors);

                const gotType = payload.ctx_slot_type || '';
                const gotName = payload.ctx_slot_name || payload.slot_name || '';
                const typeMatch = adSlotType ? (gotType === adSlotType) : true;
                const nameMatch = gotName === expectedSlot;

                if (typeMatch || nameMatch) break;

                console.log(`  [${displayName}] skipping "${gotName || gotType || '(unknown)'}" (want type=${adSlotType})`);
                await this.adReader.closeAdDebugOverlay(selectors);
                await driver.pause(500);
            }

            expect(tapped)
                .withContext(`[${displayName}] Expected to find ad debug button for slot ${expectedSlot}`)
                .toBe(true);

            if (!tapped) break;

            const expected = {
                ctx_cns_version:  expectedCnsVersion || null,
                ctx_template:     ctx_template       || null,
                ctx_page_channel: channel            || null,
                ...(platform === 'android'
                    ? {
                        ctx_slot_type: adSlotType || null,
                        slot_name: adSlotType ? `(contains) ${adSlotType}` : null,
                    }
                    : {
                        ctx_slot_name: expectedSlot,
                        slot_name: adSlotType ? `(contains) ${adSlotType}` : null,
                    }),
            };
            this._logSlot(expectedSlot, payload, expected);

            // Payload assertions
            if (expectedCnsVersion) {
                expect(payload.ctx_cns_version)
                    .withContext(`${expectedSlot}: ctx_cns_version should be ${expectedCnsVersion}`)
                    .toBe(expectedCnsVersion);
            }

            if (platform === 'android') {
                if (adSlotType) {
                    expect(payload.ctx_slot_type)
                        .withContext(`slot ${i}: ctx_slot_type should be ${adSlotType}`)
                        .toBe(adSlotType);
                    expect(payload.slot_name)
                        .withContext(`slot ${i}: slot_name should contain ${adSlotType}`)
                        .toContain(adSlotType);
                }
            } else {
                expect(payload.ctx_slot_name)
                    .withContext(`${expectedSlot}: ctx_slot_name should match expected slot`)
                    .toBe(expectedSlot);
                if (adSlotType) {
                    expect(payload.slot_name)
                        .withContext(`${expectedSlot}: slot_name should contain ${adSlotType}`)
                        .toContain(adSlotType);
                    if (payload.adUnitId) {
                        expect(payload.adUnitId)
                            .withContext(`${expectedSlot}: adUnitId should reference the ${adSlotType} unit`)
                            .toContain(adSlotType.replace(/_/g, '-'));
                    }
                }
            }

            if (ctx_template) {
                expect(payload.ctx_template)
                    .withContext(`${expectedSlot}: ctx_template should be ${ctx_template}`)
                    .toBe(ctx_template);
            }

            if (channel) {
                expect(payload.ctx_page_channel)
                    .withContext(`${expectedSlot}: ctx_page_channel should be ${channel}`)
                    .toBe(channel);
            }

            foundSlots.push(payload.slot_name || payload.ctx_slot_name || expectedSlot);

            await this.adReader.closeAdDebugOverlay(selectors);
            await driver.pause(1000);
        }

        console.log(
            `\n  [${displayName}] Validated ${foundSlots.length}/${adSlotInstances.length} slots:`,
            foundSlots.join(', ')
        );

        expect(foundSlots.length)
            .withContext(
                `[${displayName}] Expected to validate all ${adSlotInstances.length} slots ` +
                `(${adSlotInstances.join(', ')})`
            )
            .toBe(adSlotInstances.length);
    }

    // ── Private ──────────────────────────────────────────────────────────────

    /**
     * Finds and taps a content item in the current feed, scrolling down up to
     * 10 times to bring it into viewport.
     */
    async _tapContentItem(selector, displayName) {
        const { width, height } = await driver.getWindowSize();

        for (let i = 0; i < 10; i++) {
            try {
                const el = await $(selector);
                if (await el.isExisting().catch(() => false)) {
                    await el.click();
                    return;
                }
            } catch (_) {}

            await driver.action('pointer')
                .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.70) })
                .down().pause(100)
                .move({ x: Math.floor(width / 2), y: Math.floor(height * 0.30) }, 400)
                .up().perform();
            await driver.pause(1000);
        }

        console.warn(
            `[${displayName}] Could not find content item after 10 scrolls.\n` +
            `  Selector used: ${selector}\n` +
            `  Verify it with: npm run discover:ios:screen (or android) -- --screen ${this.config.componentKey}`
        );
    }
}

module.exports = DetailPanelTemplate;
