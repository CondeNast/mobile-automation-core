'use strict';

const crypto = require('crypto');

/**
 * Run-level metadata. Created once per script execution.
 * runId uses timestamp + UUID to guarantee uniqueness across parallel LT workers
 * that start within the same second.
 */
class RunContext {
    /**
     * @param {object} opts
     * @param {string} opts.platform    - 'ios' | 'android'
     * @param {string} opts.deviceName  - device label from capabilities or 'local'
     * @param {string} [opts.sessionId] - WebdriverIO / Appium session ID
     * @param {string} [opts.appBuild]  - app version / build label
     * @param {string} [opts.specFile]  - basename of the spec/script file
     */
    constructor({ platform, deviceName, sessionId = '', appBuild = '', specFile = '' }) {
        const deviceSlug = (deviceName || 'unknown')
            .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        this.runId = `${Date.now()}-${deviceSlug}-${crypto.randomUUID()}`;
        this.platform = platform;
        this.deviceName = deviceName;
        this.sessionId = sessionId;
        this.appBuild = appBuild;
        this.specFile = specFile;
        this.startedAt = Date.now();
    }

    toJSON() {
        return {
            runId: this.runId,
            platform: this.platform,
            deviceName: this.deviceName,
            sessionId: this.sessionId,
            appBuild: this.appBuild,
            specFile: this.specFile,
            startedAt: this.startedAt,
        };
    }
}

module.exports = RunContext;
