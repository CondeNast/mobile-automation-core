'use strict';

const ANSI = Object.freeze({
    reset:  '\x1b[0m',
    bold:   '\x1b[1m',
    dim:    '\x1b[2m',
    red:    '\x1b[31m',
    green:  '\x1b[32m',
    yellow: '\x1b[33m',
    cyan:   '\x1b[36m',
    white:  '\x1b[37m',
});

/**
 * Prints a formatted assertion summary table to stdout after each run.
 * Optionally accepts an ExecutionLogger to append a structured failure block.
 */
class ConsoleWriter {
    /**
     * @param {import('../ExecutionLogger')} [logger]
     */
    constructor(logger = null, { color = process.env.NO_COLOR === undefined } = {}) {
        this._logger = logger;
        this._color = Boolean(color);
    }

    async write(run, adContexts, summary) {
        console.log(this._paint('cyan', '\n═══════════════════════════════════════════════════════════'));
        console.log(this._paint('cyan', ` GAM Assertion Report — ${run.platform} / ${run.deviceName}`, true));
        console.log(this._paint('cyan', `  Run: ${run.runId}`));
        console.log(this._paint('cyan', '═══════════════════════════════════════════════════════════'));

        for (const ctx of adContexts) {
            const contextPassed = ctx.passed();
            const icon = contextPassed ? '✓' : '✗';
            console.log(this._paint(
                contextPassed ? 'green' : 'red',
                `\n  ${icon} ${ctx.adId}`,
                true
            ));
            for (const a of ctx.assertions) {
                const badge = a.status === 'PASSED' ? '  PASS' : a.status === 'FAILED' ? '  FAIL' : '  SKIP';
                const color = a.status === 'PASSED' ? 'green' : a.status === 'FAILED' ? 'red' : 'yellow';
                if (a.status === 'FAILED') {
                    console.log(this._paint(color, `    ${badge}  ${a.name}`));
                    console.log(this._paint(color, `          expected: ${String(a.expected)}`));
                    console.log(this._paint(color, `          actual:   ${String(a.actual)}`));
                    continue;
                }
                const detail = a.status === 'SKIPPED'
                    ? `expected=${String(a.expected)}  actual=(missing)`
                    : '';
                console.log(this._paint(color, `    ${badge}  ${a.name.padEnd(22)} ${detail}`));
            }
        }

        console.log('\n───────────────────────────────────────────────────────────');
        const summaryColor = summary.failed > 0 || summary.missing > 0
            ? 'red'
            : summary.total > 0 ? 'green' : 'yellow';
        console.log(this._paint(
            summaryColor,
            ` Ads: ${summary.passed}/${summary.total} passed, ${summary.missing} missing  |  ` +
            `Assertions: ${summary.assertionTotal - summary.assertionFailed}/${summary.assertionTotal} passed`,
            true
        ));
        if (summary.sectionCoverage.missing === null) {
            console.log(this._paint('yellow', ` Sections: ${summary.sectionCoverage.observed}/${summary.sectionCoverage.configured} observed (coverage incomplete)`));
        } else {
            const sectionColor = summary.sectionCoverage.missing > 0 ? 'red' : 'green';
            console.log(this._paint(sectionColor, ` Sections: ${summary.sectionCoverage.observed}/${summary.sectionCoverage.configured} observed, ${summary.sectionCoverage.missing} missing`));
        }
        console.log(this._paint('cyan', '═══════════════════════════════════════════════════════════\n'));

        if (this._logger && this._logger.failures.length > 0) {
            this._printExecutionFailures(this._logger);
        }
    }

    /**
     * Print the structured step-failure block from ExecutionLogger.
     * Each attribute label is cyan; values are plain white; the failure
     * header line and duration warning labels stay red/yellow.
     * @param {import('../ExecutionLogger')} logger
     */
    _printExecutionFailures(logger) {
        const blocks = logger.failureLines();
        console.log(
            this._paint('dim', '┌─ ') +
            this._paint('red', `Execution Failures (${blocks.length})`, true) +
            this._paint('dim', ' ─────────────────────────────────')
        );
        for (const block of blocks) {
            for (const line of block.split('\n')) {
                console.log(this._colorFailureLine(line));
            }
            console.log(this._paint('dim', '│'));
        }
        console.log(this._paint('dim', '└───────────────────────────────────────────────────────────\n'));
    }

    /**
     * Color a single line from failureLines() output.
     *   ✗ [tag] file.js        → red bold  (failure header)
     *   Stage: / Category: /   → cyan label + white value
     *   Reason:                → cyan label + white value (reason may be long)
     *   Duration: … ← timeout  → cyan label + yellow value
     *   Duration: … ← instant  → cyan label + red value
     *   Screenshot:            → cyan label + dim value
     *   Attempts:              → cyan label + white value
     * @param {string} line
     * @returns {string}
     */
    _colorFailureLine(line) {
        // Failure header: "✗ [vogue/ios][home-watch] home-watch.spec.js"
        if (line.startsWith('✗ ')) {
            return this._paint('red', line, true);
        }

        // Attribute lines: "  Label:   value"
        const attrMatch = line.match(/^(\s+)(\w[\w\s]+?):\s+([\s\S]*)$/);
        if (attrMatch) {
            const indent = attrMatch[1];
            const label  = attrMatch[2];
            const value  = attrMatch[3];

            const coloredLabel = this._paint('cyan', `${label}:`);
            let coloredValue;
            if (label === 'Duration') {
                if (value.includes('← timeout') || value.includes('← instant')) {
                    coloredValue = this._paint('yellow', value);
                } else {
                    coloredValue = value;
                }
            } else if (label === 'Screenshot') {
                coloredValue = this._paint('dim', value);
            } else {
                coloredValue = value;
            }
            return `${indent}${coloredLabel}   ${coloredValue}`;
        }

        return line;
    }

    _paint(color, value, bold = false) {
        if (!this._color) return value;
        return `${bold ? ANSI.bold : ''}${ANSI[color] || ''}${value}${ANSI.reset}`;
    }

    /**
     * Print the final run summary table (called from spec finally blocks
     * when no ReportManager finalize is available, e.g. setup failures).
     *
     * @param {import('../ExecutionLogger')} logger
     * @param {{ component: string, platform: string }} context
     */
    static printRunSummary(logger, { testResults = [] } = {}) {
        const total  = testResults.length;
        const passed = testResults.filter(t => t.passed).length;
        const failed = total - passed;

        console.log('\nRun Summary');
        console.log('────────────────────────────────');
        console.log(`Tests:       ${total}`);
        console.log(`Passed:      ${passed}`);
        console.log(`Failed:      ${failed}`);

        if (failed > 0) {
            console.log('\nFailures:');
            testResults
                .filter(t => !t.passed)
                .forEach((t, i) => {
                    console.log(`${i + 1}. ${t.component} / ${t.slot || '—'}`);
                    console.log(`   ${t.stage} — ${t.reason}`);
                });
        }
        console.log('');
    }
}

module.exports = ConsoleWriter;
