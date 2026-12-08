'use strict';

/**
 * Builds and prints the structured management-level ad validation report for any
 * scrollable feed tab.
 *
 * Every expected ad position adds one row.  The report distinguishes between five
 * failure categories so the team can separate ad-placement regressions from GAM
 * misconfigurations from infrastructure issues.
 *
 * Failure categories (used as result strings):
 *   PASS
 *   FAIL — Missing placement      (expected ad not found in scroll range)
 *   FAIL — GAM mismatch           (ad found, but payload field differs from expected)
 *   FAIL — Debug error            (ad debug panel reported an error code)
 *   FAIL — Centering / interaction (ad could not be positioned for debug tap)
 */
class AdValidationReport {

    static RESULT = {
        PASS:         'PASS',
        MISSING:      'FAIL — Missing',
        GAM_MISMATCH: 'FAIL — GAM mismatch',
        DEBUG_ERROR:  'FAIL — Debug error',
        INTERACTION:  'FAIL — Interaction',
        PLACEMENT:    'FAIL — Placement',
        INCOMPLETE:   'FAIL — Incomplete coverage',
        AD_LOAD_TIMEOUT: 'WARN — Ad load timeout',
        UNOBSERVED_SECTION: 'WARN — Section unobserved',
        COMPONENT_PATTERN: 'FAIL — Component pattern',
    };

    constructor() {
        this._rows = [];
        this._summary = {
            sectionsDiscovered: 0,
            modulesDiscovered:  0,
            expectedAds:        0,
            detectedAds:        0,
            validatedAds:       0,
            missingAds:         0,
            gamFailures:        0,
            debugErrors:        0,
            interactionFailures:0,
            extraAds:           0,
            placementChecks:    0,
            placementPasses:    0,
            placementViolations:0,
            failedPlacements:   0,
            incompleteCoverage: 0,
            adLoadTimeouts:     0,
            unobservedSections: 0,
            componentPatternFailures: 0,
        };
        this._failedPlacementKeys = new Set();
        this._phase3Execution = null;
        this._validatedSlotNames = new Set(); // tracks exact ctx_slot_name values seen
    }

    /**
     * Records the outcome of one expected ad position.
     *
     * @param {object} p
     * @param {string} p.region     e.g. 'Selected For You', 'Your Sections', 'Common Pattern'
     * @param {string} p.component  e.g. 'After SFY block', 'Runway', 'Modules 1–3'
     * @param {string} p.expectedAd e.g. 'Ad 1', 'Ad 2 (Runway)'
     * @param {string} p.result     One of AdValidationReport.RESULT.*
     * @param {string} [p.detail]   Extra context: slot name, error code, etc.
     */
    addRow({ region, component, expectedAd, result, detail }) {
        this._rows.push({ region, component, expectedAd, result: result || AdValidationReport.RESULT.PASS, detail: detail || '' });
        this._summary.expectedAds++;

        switch (result) {
            case AdValidationReport.RESULT.PASS:         this._summary.validatedAds++;        break;
            case AdValidationReport.RESULT.MISSING:      this._summary.missingAds++;          break;
            case AdValidationReport.RESULT.GAM_MISMATCH: this._summary.gamFailures++;         break;
            case AdValidationReport.RESULT.DEBUG_ERROR:  this._summary.debugErrors++;         break;
            case AdValidationReport.RESULT.INTERACTION:  this._summary.interactionFailures++; break;
        }
    }

    /** Call when an ad is found in the feed (regardless of debug validation outcome). */
    recordDetectedAd() { this._summary.detectedAds++; }

    /** Call each time a new unique section heading is discovered. */
    recordSection()    { this._summary.sectionsDiscovered++; }

    /** Call each time a new unique content module is registered. */
    recordModule()     { this._summary.modulesDiscovered++; }

    /** Call when an unexpected extra ad is found (not at an expected position). */
    recordExtraAd()    { this._summary.extraAds++; }

    /** Call with the exact ctx_slot_name from the GAM payload after a successful validation. */
    recordSlotValidated(slotName) { if (slotName) this._validatedSlotNames.add(slotName); }

    /**
     * Records a Phase 3 placement result independently from the ad's GAM row.
     * Multiple violations may refer to one affected placement (for example the
     * missing boundary after module 3 and the late ad after module 4). Rows retain
     * both facts, while failedPlacements counts their shared placementKey once.
     */
    recordPlacement({ groupNumber, modules, adLabel, passed, detail, placementKey, kind }) {
        this._rows.push({
            region: 'Phase 3 Placement',
            component: `Group ${groupNumber} (${modules} module${modules === 1 ? '' : 's'})`,
            expectedAd: adLabel || 'Missing',
            result: passed ? AdValidationReport.RESULT.PASS : AdValidationReport.RESULT.PLACEMENT,
            detail: detail || (passed ? `Exactly ${modules} module${modules === 1 ? '' : 's'} before advertisement` : ''),
            placementKind: kind || (passed ? 'correct' : 'unknown'),
        });
        this._summary.placementChecks++;
        if (passed) {
            this._summary.placementPasses++;
            return;
        }

        this._summary.placementViolations++;
        const key = placementKey || `phase3-placement-${this._summary.placementChecks}`;
        if (!this._failedPlacementKeys.has(key)) {
            this._failedPlacementKeys.add(key);
            this._summary.failedPlacements++;
        }
    }

    recordIncompleteCoverage(detail) {
        this._rows.push({
            region: 'Phase 3 Placement', component: 'Coverage boundary',
            expectedAd: 'Next feed item', result: AdValidationReport.RESULT.INCOMPLETE,
            detail: detail || 'Configured coverage limit reached before placement could be decided',
        });
        this._summary.incompleteCoverage++;
    }

    recordAdLoadTimeout(detail) {
        this._rows.push({
            region: 'Common Pattern', component: 'Ad loading',
            expectedAd: 'Phase 3 ad', result: AdValidationReport.RESULT.AD_LOAD_TIMEOUT,
            detail: detail || 'Ad container visible but debug control did not become ready',
        });
        this._summary.adLoadTimeouts++;
    }

    /** Records configured feed sections that never rendered, independently of ad gaps. */
    recordUnobservedSection(sectionName, detail) {
        this._rows.push({
            region: 'Your Sections', component: sectionName,
            expectedAd: 'Section block', result: AdValidationReport.RESULT.UNOBSERVED_SECTION,
            detail: detail || 'Configured section was not observed in the Home feed',
        });
        this._summary.unobservedSections++;
    }

    recordComponentPatternFailure(identity, detail) {
        this._rows.push({
            region: 'Phase 3 Placement', component: identity || 'Incomplete story module',
            expectedAd: 'Image + title', result: AdValidationReport.RESULT.COMPONENT_PATTERN,
            detail: detail || 'Story module did not expose both its image and title',
        });
        this._summary.componentPatternFailures++;
    }

    setPhase3Execution(execution) {
        this._phase3Execution = { ...execution };
    }

    getSummary() { return { ...this._summary }; }

    print() {
        const COL = [22, 20, 16, 22, 30];
        const pad  = (s, n) => String(s || '').padEnd(n).slice(0, n);
        const line = cells => '  │ ' + cells.map((c, i) => pad(c, COL[i])).join(' │ ') + ' │';
        const bar  = ch => '  ' + ch[0] + COL.map(n => ch[1].repeat(n)).join(ch[2]) + ch[3];

        console.log('\n' + bar(['┌', '─', '┬', '┐']));
        console.log(line(['Region', 'Component', 'Expected Ad', 'Result', 'Detail']));
        console.log(bar(['├', '─', '┼', '┤']));

        for (const r of this._rows) {
            console.log(line([r.region, r.component, r.expectedAd, r.result, r.detail]));
        }

        console.log(bar(['└', '─', '┴', '┘']));

        const s = this._summary;
        const pass  = s.validatedAds;
        const total = s.expectedAds;
        const pct   = total ? Math.round((pass / total) * 100) : 0;

        console.log(`
  Home Tab Ad Validation — Summary
  ──────────────────────────────────────────────────────
  Sections discovered   : ${s.sectionsDiscovered}
  Content modules seen  : ${s.modulesDiscovered}
  Expected ad positions : ${total}
  Ads detected in feed  : ${s.detectedAds}
  ──────────────────────────────────────────────────────
  PASS                  : ${pass}  (${pct}%)
  FAIL — Missing        : ${s.missingAds}
  FAIL — GAM mismatch   : ${s.gamFailures}
  FAIL — Debug error    : ${s.debugErrors}
  FAIL — Interaction    : ${s.interactionFailures}
  Placement passes      : ${s.placementPasses}
  Placement violations  : ${s.placementViolations}
  Failed placements     : ${s.failedPlacements}
  Incomplete coverage   : ${s.incompleteCoverage}
  Ad-loading timeouts   : ${s.adLoadTimeouts}
  Unobserved sections   : ${s.unobservedSections}
  Component failures    : ${s.componentPatternFailures}
  Unexpected extra ads  : ${s.extraAds}
  ══════════════════════════════════════════════════════`);

        if (this._phase3Execution) {
            const p = this._phase3Execution;
            console.log(
                `  Phase 3 coverage       : ${p.placementsProcessed}/${p.targetAds} placement(s)\n` +
                `  Phase 3 ads detected   : ${p.adsDetected}\n` +
                `  Phase 3 GAM passed     : ${p.gamPassed}\n` +
                `  Phase 3 GAM failed     : ${p.gamFailed}\n` +
                `  Phase 3 safety scrolls : ${p.scrolls}/${p.maxScrolls}\n` +
                `  Phase 3 stop reason    : ${p.stopReason}`
            );
        }
    }

    /**
     * Runs jasmine assertions against the collected results.
     * Missing ads are reported as failures; GAM mismatches and debug errors have
     * already been asserted inline during validation.
     */
    assertCoverage(_adSlotInstances) {
        const s = this._summary;

        // Coverage is dynamic: Phase 1 has its own row, Phase 2 derives the
        // rendered section count, and Phase 3 enforces its configured target.
        // A static slot list is therefore not treated as an exact expected set.

        if (s.missingAds > 0) {
            const missingRows = this._rows
                .filter(r => r.result === AdValidationReport.RESULT.MISSING)
                .map(r => `${r.region} / ${r.component}: ${r.expectedAd}`)
                .join('; ');
            fail(`[Home Feed] ${s.missingAds} expected ad(s) were not found: ${missingRows}`);
        }

        if (s.placementViolations > 0) {
            const placementRows = this._rows
                .filter(r => r.result === AdValidationReport.RESULT.PLACEMENT);
            const strictPlacement = Boolean(this._phase3Execution && this._phase3Execution.strictPlacement);
            const hardViolations = strictPlacement
                ? placementRows
                : placementRows.filter(r => r.placementKind === 'extra');
            const violations = hardViolations
                .map(r => `${r.component}: ${r.detail}`)
                .join('; ');
            if (hardViolations.length > 0) {
                fail(
                    `[Home Feed] Phase 3 placement failed: ` +
                    `${hardViolations.length} hard violation(s). ${violations}`
                );
            }
        }

        if (s.incompleteCoverage > 0) {
            fail('[Home Feed] Phase 3 coverage was incomplete; strict placement cannot be reported as passed.');
        }

        if (s.componentPatternFailures > 0) {
            fail(`[Home Feed] ${s.componentPatternFailures} incomplete Phase 3 story module(s) were observed.`);
        }

        if (s.gamFailures > 0 || s.debugErrors > 0 || s.interactionFailures > 0) {
            fail(
                `[Home Feed] Ad validation failed independently of placement: ` +
                `GAM=${s.gamFailures}, debug=${s.debugErrors}, interaction=${s.interactionFailures}, ` +
                `loadTimeoutWarnings=${s.adLoadTimeouts}.`
            );
        }
    }
}

module.exports = AdValidationReport;
