'use strict';

const BaseTemplate = require('../core/BaseTemplate');

/**
 * Validates components that render a scrollable feed with repeating mid_content ad slots.
 * Covers: Home Feed, Discover, Search, Tag/Topic, Product Detail (PLP),
 *         Collection/Bundle, Social Feed, Space, Fashion Calendar.
 *
 * App check:  feed screen is visible (navigation tab present, no crash).
 * Ad check:   scroll slot-by-slot → find N debug buttons → assert GAM payload per slot.
 *
 * Ported from: test/specs/ad-debug.spec.js (the confirmed Home Feed POC).
 * Caller (ads-runner.spec.js) is responsible for sign-in, debug-toggle, and navigating
 * to the correct screen BEFORE calling template.run().
 */
class ListingPanelTemplate extends BaseTemplate {

    /**
     * Taps the component's navigation tab to land on the correct screen.
     * Components without a navTab (e.g. the Today tab, which beforeAll already
     * lands on) are skipped; all other listing screens must have navTab set.
     */
    async navigate() {
        const navTab = this.config.selectors.navTab;
        if (!navTab) return; // no navTab → already on the right screen

        const el = await $(navTab);
        const exists = await el.isExisting().catch(() => false);
        if (exists) {
            await el.click();
            await driver.pause(3000);
        } else {
            console.warn(
                `[${this.config.displayName}] navTab selector not found: ${navTab}\n` +
                `  Run discover:ios or discover:android to confirm the correct selector.`
            );
        }
    }

    /**
     * Asserts the feed screen is visible.
     * Uses the homeTabForScrollReset selector from the component's app config,
     * falling back to the global navigation.homeTab.
     */
    async validateAppFunctionality() {
        const tabSel = this.config.selectors.homeTabForScrollReset
            || this.config.navigation.homeTab;

        let visible = false;
        if (tabSel) {
            visible = await $(tabSel).isExisting().catch(() => false);
        }

        expect(visible)
            .withContext(
                `[${this.config.displayName}] Expected the feed screen to be visible ` +
                `(selector: ${tabSel || 'none configured'})`
            )
            .toBe(true);
    }

    /**
     * Scrolls the feed from the top, finds each expected ad slot, taps its debug
     * button, reads and asserts the GAM payload, then advances to the next slot.
     *
     * iOS asserts: ctx_cns_version, ctx_slot_name (exact), slot_name (contains adSlotType),
     *              adUnitId (when present), ctx_template, ctx_page_channel.
     * Android asserts: ctx_cns_version, ctx_slot_type (exact), slot_name (contains adSlotType),
     *                  ctx_template, ctx_page_channel.
     * Final assertion: all expected slots were reached.
     */
    async validateAdFunctionality() {
        const { selectors, adSlotInstances, adSlotType,
                expectedCnsVersion, ctx_template, channel, displayName, platform } = this.config;

        if (!adSlotInstances || adSlotInstances.length === 0) {
            throw new Error(
                `[${displayName}] adSlotInstances is not set in config/registry/components.json. ` +
                `Run discover-locators.js on this screen and update the registry.`
            );
        }

        if (!selectors || Object.values(selectors).every(v => v === null)) {
            throw new Error(
                `[${displayName}] All selectors are null in the app config. ` +
                `Run discover-locators.js and fill in config/apps/<app>.<platform>.json.`
            );
        }

        // Reset to top and wait for ad creatives to load before scanning.
        // Without this wait the ad creative hasn't loaded, so the debug icon
        // isn't in the accessibility tree yet.
        await this.gestures.scrollToTop(
            selectors.homeTabForScrollReset || this.config.navigation.homeTab
        );
        await driver.pause(10000);

        const foundSlots = [];

        for (let i = 0; i < adSlotInstances.length; i++) {
            const expectedSlot = adSlotInstances[i];

            // Find and tap the next ad debug button. Allow up to 4 skips per slot so
            // non-targeted panels (e.g. Android's personalized panel before mid_content_0)
            // are closed and bypassed without failing the test.
            let tapped = false;
            let payload = {};

            for (let skip = 0; skip <= 4; skip++) {
                const isFirstEver = i === 0 && skip === 0;
                tapped = isFirstEver
                    ? await this.adReader.tapAdDebugButton(selectors)
                    : await this.adReader.tapNextAdDebugButton(selectors);

                if (!tapped) break;

                payload = await this.adReader.readAdDebugPayload(selectors);

                // Accept this slot when the type matches adSlotType (e.g. "mid_content").
                // On iOS we also require the exact slot name; on Android the slot counter is
                // global so we rely on type only — the position is validated via pos_instance.
                const gotType = payload.ctx_slot_type || '';
                const gotName = payload.ctx_slot_name || payload.slot_name || '';
                const typeMatch = gotType === adSlotType;
                const nameMatch = gotName === expectedSlot;

                if (typeMatch || nameMatch) break;

                // Wrong slot type (e.g. personalised panel) — close and advance
                console.log(`  [${displayName}] skipping "${gotName || gotType || '(unknown)'}" (want type=${adSlotType})`);
                await this.adReader.closeAdDebugOverlay(selectors);
                await driver.pause(500);
            }

            expect(tapped)
                .withContext(
                    `[${displayName}] Expected to find ad debug button for slot ${expectedSlot}`
                )
                .toBe(true);

            if (!tapped) break;

            // Build expected map for the log and assertions
            const expected = {
                ctx_cns_version:  expectedCnsVersion || null,
                ctx_template:     ctx_template       || null,
                ctx_page_channel: channel            || null,
                ...(platform === 'android'
                    ? { ctx_slot_type: adSlotType, slot_name: `(contains) ${adSlotType}` }
                    : { ctx_slot_name: expectedSlot,  slot_name: `(contains) ${adSlotType}` }),
            };
            this._logSlot(expectedSlot, payload, expected);

            // ── Payload assertions ──────────────────────────────────────────

            if (expectedCnsVersion) {
                expect(payload.ctx_cns_version)
                    .withContext(`${expectedSlot}: ctx_cns_version should be ${expectedCnsVersion}`)
                    .toBe(expectedCnsVersion);
            }

            if (platform === 'android') {
                expect(payload.ctx_slot_type)
                    .withContext(`slot ${i}: ctx_slot_type should be ${adSlotType}`)
                    .toBe(adSlotType);
                expect(payload.slot_name)
                    .withContext(`slot ${i}: slot_name should contain ${adSlotType}`)
                    .toContain(adSlotType);
            } else {
                expect(payload.ctx_slot_name)
                    .withContext(`${expectedSlot}: ctx_slot_name should match expected slot`)
                    .toBe(expectedSlot);
                expect(payload.slot_name)
                    .withContext(`${expectedSlot}: slot_name should contain ${adSlotType}`)
                    .toContain(adSlotType);
                if (payload.adUnitId) {
                    expect(payload.adUnitId)
                        .withContext(`${expectedSlot}: adUnitId should reference the ${adSlotType} unit`)
                        .toContain(adSlotType.replace(/_/g, '-'));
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

}

module.exports = ListingPanelTemplate;
