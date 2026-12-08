'use strict';

/**
 * Tracks every discovered feed element (ads, sections, content modules) during a
 * scrollable feed traversal.  All deduplication and state for the three-phase state machine
 * lives here so the feed template remains readable.
 *
 * Deduplication strategy
 * ──────────────────────
 * Ads       — primary key: GAM slot name from payload (ctx_slot_name / slot_name).
 *             Fallback when payload is absent: position bucket on a 30 px grid.
 *             A 30 px grid is tighter than the old 50 px because the ad debug overlay
 *             repositions the feed by a variable amount when it closes.
 *
 * Sections  — primary key: section heading text (label / text content).
 *
 * Modules   — primary key: position bucket on a 20 px grid (finer than ads because
 *             content cards are smaller and closer together).
 *
 * Module counter
 * ──────────────
 * Counts unique content modules since the last validated ad.
 * Reset to 0 after each ad that is successfully validated (PASS or FAIL-Missing).
 * Incrementing is idempotent — the same module ID never increments the counter twice.
 */
class FeedElementRegistry {

    /**
     * @param {object} opts
     * @param {number} [opts.adGridPx=30]     Grid bucket size for ad position deduplication.
     * @param {number} [opts.moduleGridPx=20] Grid bucket size for module position deduplication.
     */
    constructor({ adGridPx = 30, moduleGridPx = 20 } = {}) {
        this._adGridPx     = adGridPx;
        this._moduleGridPx = moduleGridPx;
        this._ads      = new Map();   // fingerprint → AdRecord
        this._sections = new Map();   // label       → SectionRecord
        this._modules  = new Map();   // positionId  → ModuleRecord

        // Module counter: unique modules seen since the last ad boundary.
        this._modulesSinceLastAd = 0;
        this._modulesSeenInCurrentGroup = new Set(); // IDs counted in this group

        // Ordered timeline of all validated ads (for the report).
        this._adTimeline = [];
    }

    // ── Ad tracking ──────────────────────────────────────────────────────────

    /**
     * Returns a stable fingerprint for an ad.
     * Uses the GAM slot name when available (most stable).
     * Falls back to a position bucket when the payload is absent or incomplete.
     */
    adFingerprint(slotName, rect) {
        if (slotName) return `slot:${slotName}`;
        if (rect) return `pos:${Math.round(rect.x / this._adGridPx)}:${Math.round(rect.y / this._adGridPx)}`;
        return `unknown:${Date.now()}`;
    }

    hasAd(fingerprint) {
        return this._ads.has(fingerprint);
    }

    registerAd(fingerprint, record) {
        this._ads.set(fingerprint, record);
        this._adTimeline.push(record);
    }

    getAdCount() {
        return this._ads.size;
    }

    getAdTimeline() {
        return [...this._adTimeline];
    }

    // ── Section tracking ─────────────────────────────────────────────────────

    hasSection(label) {
        return this._sections.has(label);
    }

    registerSection(label, record) {
        this._sections.set(label, record);
    }

    getSections() {
        return [...this._sections.values()];
    }

    getSectionCount() {
        return this._sections.size;
    }

    // ── Module tracking and counter ───────────────────────────────────────────

    /**
     * Returns a stable position ID for a content module.
     * Uses the configured moduleGridPx grid (default 20 px) — fine enough to distinguish
     * adjacent cards but coarse enough to survive minor layout shifts after overlay close.
     */
    moduleId(rect) {
        return `${Math.round(rect.x / this._moduleGridPx)}:${Math.round(rect.y / this._moduleGridPx)}`;
    }

    /**
     * Attempts to register a new module.
     * Returns true and increments the counter only if this module has not been seen
     * before in ANY scroll step (global deduplication) and also not yet in the
     * current group (group deduplication prevents counter overshoot on partial scrolls).
     */
    registerModule(id, record) {
        if (this._modules.has(id)) return false;           // globally seen
        if (this._modulesSeenInCurrentGroup.has(id)) return false; // group-level guard
        this._modules.set(id, record);
        this._modulesSeenInCurrentGroup.add(id);
        this._modulesSinceLastAd++;
        return true;
    }

    getModuleCount() {
        return this._modules.size;
    }

    getModulesSinceLastAd() {
        return this._modulesSinceLastAd;
    }

    /**
     * Called after an ad boundary (whether ad was PASS or FAIL-Missing).
     * Resets the per-group counter so the next group starts fresh.
     */
    resetModuleCounter() {
        this._modulesSinceLastAd = 0;
        this._modulesSeenInCurrentGroup.clear();
    }
}

module.exports = FeedElementRegistry;
