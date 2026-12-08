'use strict';

/**
 * Tracks observed GAM slot indices to detect continuity gaps in the sequence.
 *
 * A "gap" is a slot index that was never directly observed between two consecutive
 * forward observations (e.g. mid_content_1 → mid_content_3 implies a gap at mid_content_2).
 *
 * Responsibilities:
 *   - Record each forward slot observation and maintain the highest index seen.
 *   - Detect and record new gap slot names on each forward jump.
 *   - Distinguish backward/repeated slots from genuine gaps.
 *   - Reconcile pending gaps against the full set of observed slot names at run end.
 *
 * This class is intentionally free of Appium, reporting, and phase-transition logic.
 * HomeFeedTemplate._phaseCommonPattern owns those concerns.
 *
 * Shared across Phase 1, Phase 2 and Phase 3 via the initialHighest parameter:
 *   const tracker = new SlotGapDetector('mid_content', highestPhase12Slot);
 */
class SlotGapDetector {
    /**
     * @param {string} slotType       Slot type prefix, e.g. 'mid_content'.
     * @param {number|null} initialHighest  Highest slot index already validated before Phase 3
     *   (from Phase 1 and Phase 2 slots in ctx.seenSlotNames).  null when no prior slots exist.
     */
    constructor(slotType = 'mid_content', initialHighest = null) {
        this._slotType = slotType;
        this._pattern = new RegExp(`^${slotType}_(-?\\d+)$`);
        this._highestForwardSlot = initialHighest;
        // slotName → 'pending' | 'recovered'
        this._gaps = new Map();
    }

    /**
     * Registers a newly observed slot name.
     *
     * For a forward slot (index > highestForwardSlot), records any skipped slot indices
     * between the previous highest and this one, and updates the highest.
     * Returns an array of gap slot names newly detected by this observation.
     *
     * For a backward or repeated slot (index <= highestForwardSlot), does NOT update
     * highestForwardSlot and returns an empty array.  The caller checks isBackward()
     * before deciding how to report the slot.
     *
     * @param {string} slotName  e.g. 'mid_content_3'
     * @returns {string[]}       Newly detected gap slot names, e.g. ['mid_content_2']
     */
    observe(slotName) {
        const match = slotName.match(this._pattern);
        if (!match) return [];

        const slotIndex = Number(match[1]);

        if (this._highestForwardSlot === null) {
            this._highestForwardSlot = slotIndex;
            return [];
        }

        if (slotIndex <= this._highestForwardSlot) {
            // Backward or repeated — highestForwardSlot unchanged; caller handles.
            return [];
        }

        const newGaps = [];
        for (let gap = this._highestForwardSlot + 1; gap < slotIndex; gap++) {
            const gapName = `${this._slotType}_${gap}`;
            if (!this._gaps.has(gapName)) {
                this._gaps.set(gapName, 'pending');
                newGaps.push(gapName);
            }
        }
        this._highestForwardSlot = slotIndex;
        return newGaps;
    }

    /**
     * Returns true when the slot index is at or behind the highest forward slot seen.
     * A backward slot is NOT automatically a gap — it may be a repeated/recycled cell.
     * Callers should also check getUnresolved() to distinguish gap-recovery from true repeats.
     *
     * @param {string} slotName
     */
    isBackward(slotName) {
        const match = slotName.match(this._pattern);
        if (!match || this._highestForwardSlot === null) return false;
        return Number(match[1]) <= this._highestForwardSlot;
    }

    /**
     * Checks each pending gap against observedSlots.  Any pending gap whose slot name
     * appears in the set is marked 'recovered'.
     *
     * Call this once, after Phase 3 completes, passing ctx.seenSlotNames.
     *
     * @param {Set<string>} observedSlots  The seenSlotNames set from ctx (all phases).
     * @returns {string[]}  Slot names that were promoted to 'recovered' by this call.
     */
    reconcile(observedSlots) {
        const recovered = [];
        for (const [gapName, status] of this._gaps) {
            if (status === 'pending' && observedSlots.has(gapName)) {
                this._gaps.set(gapName, 'recovered');
                recovered.push(gapName);
            }
        }
        return recovered;
    }

    /** Highest slot index observed so far, or null if no slots have been observed. */
    getHighestForwardSlot() {
        return this._highestForwardSlot;
    }

    /** Total number of gap records (pending + recovered). */
    gapCount() {
        return this._gaps.size;
    }

    /** All pending (unresolved) gap slot names. */
    getUnresolved() {
        return [...this._gaps.entries()]
            .filter(([, s]) => s === 'pending')
            .map(([name]) => name);
    }

    /** All recovered gap slot names. */
    getRecovered() {
        return [...this._gaps.entries()]
            .filter(([, s]) => s === 'recovered')
            .map(([name]) => name);
    }

    /** Returns configured slots that were never directly observed, including trailing slots. */
    getMissingConfigured(configuredSlots, observedSlots) {
        const observed = observedSlots instanceof Set ? observedSlots : new Set(observedSlots || []);
        return (configuredSlots || []).filter(slot => !observed.has(slot));
    }
}

module.exports = SlotGapDetector;
