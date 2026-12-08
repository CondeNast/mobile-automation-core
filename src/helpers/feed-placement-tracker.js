'use strict';

/**
 * Pure state machine for Home Feed Phase 3's strict "exactly N modules, then 1 ad" rule.
 * It owns only rendered-order placement state; device interaction and reporting
 * remain in HomeFeedTemplate.
 */
class AdPlacementTracker {
    constructor(modulesPerAd = 3) {
        if (!Number.isInteger(modulesPerAd) || modulesPerAd <= 0) {
            throw new Error('modulesPerAd must be a positive integer');
        }
        this.modulesPerAd = modulesPerAd;
        this.modulesSinceLastAd = 0;
        this.groupNumber = 1;
        this.totalModules = 0;
        this.totalAds = 0;
        this._seenModules = new Set();
        this._seenAds = new Set();
        this._missingRecordedForGroup = false;
    }

    processModule(identity) {
        if (!identity || this._seenModules.has(identity)) return { duplicate: true, events: [] };
        this._seenModules.add(identity);

        const events = [];
        // The (modulesPerAd+1)th module proves the boundary was crossed without an ad.
        // Record this once and never erase it later.
        if (this.modulesSinceLastAd === this.modulesPerAd && !this._missingRecordedForGroup) {
            this._missingRecordedForGroup = true;
            events.push(this._missingEvent(`Module ${this.modulesPerAd + 1} observed before the required advertisement`));
        }

        this.modulesSinceLastAd++;
        this.totalModules++;
        return { duplicate: false, events };
    }

    processAd(identity) {
        if (!identity || this._seenAds.has(identity)) return { duplicate: true, events: [] };
        this._seenAds.add(identity);

        const count = this.modulesSinceLastAd;
        let passed = count === this.modulesPerAd && !this._missingRecordedForGroup;
        let reason = '';
        let kind = 'correct';

        if (count === 0) {
            kind = 'extra';
            reason = 'Unexpected consecutive/extra advertisement';
        } else if (count < this.modulesPerAd) {
            kind = 'early';
            reason = `Early advertisement after ${count} module${count === 1 ? '' : 's'}; expected exactly ${this.modulesPerAd}`;
        } else if (count > this.modulesPerAd || this._missingRecordedForGroup) {
            kind = 'late';
            reason = `Late advertisement after ${count} modules; required boundary after module ${this.modulesPerAd} was missed`;
        }

        const event = {
            type: 'ADVERTISEMENT',
            groupNumber: this.groupNumber,
            placementKey: `phase3-group-${this.groupNumber}`,
            modules: count,
            passed,
            kind,
            reason,
        };

        this.totalAds++;
        this.groupNumber++;
        this.modulesSinceLastAd = 0;
        this._missingRecordedForGroup = false;
        return { duplicate: false, events: [event] };
    }

    finalizeFeedEnd() {
        if (this.modulesSinceLastAd === this.modulesPerAd && !this._missingRecordedForGroup) {
            this._missingRecordedForGroup = true;
            return [this._missingEvent(`Feed ended after ${this.modulesPerAd} modules with no advertisement`)];
        }
        return [];
    }

    _missingEvent(reason) {
        return {
            type: 'MISSING_AD',
            groupNumber: this.groupNumber,
            placementKey: `phase3-group-${this.groupNumber}`,
            modules: this.modulesPerAd,
            passed: false,
            kind: 'missing',
            reason,
        };
    }
}

module.exports = AdPlacementTracker;
