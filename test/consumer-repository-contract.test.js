'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const core = require('../index');
const TemplateRegistry = require('../src/core/TemplateRegistry');
const TestSetup = require('../src/setup/TestSetup');
const ReportManager = require('../src/reporting/ReportManager');

describe('consumer repository contract', () => {
    let appRoot;

    beforeEach(() => {
        appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-core-consumer-'));
        const configDir = path.join(appRoot, 'apps/example/config');
        const templatesDir = path.join(appRoot, 'apps/example/templates');
        const pageObjectsDir = path.join(appRoot, 'apps/example/pageobjects');
        fs.mkdirSync(configDir, { recursive: true });
        fs.mkdirSync(templatesDir, { recursive: true });
        fs.mkdirSync(pageObjectsDir, { recursive: true });

        fs.writeFileSync(path.join(configDir, 'components.json'), JSON.stringify({
            components: {
                home: {
                    displayName: 'Example Home',
                    archetype: 'ExampleTemplate',
                    validators: [],
                    adSlotInstances: [],
                },
            },
        }));
        fs.writeFileSync(path.join(configDir, 'app.json'), JSON.stringify({
            bundleId: 'com.example.app',
            debug: { settingsButton: '~Settings' },
            consent: { selectors: { accept: '~Accept' } },
            navigation: { homeTab: '~HOME' },
            ftue: { signInButton: '~Sign In' },
            preferences: { skipButton: '~Skip' },
            templates: { home: { screenPresenceSelector: '~home.loaded' } },
        }));
        fs.writeFileSync(path.join(configDir, 'app.ios.json'), JSON.stringify({
            debug: { debugToolButton: '~Debug' },
            templates: { home: { platformSelector: '~ios.home' } },
        }));
        fs.writeFileSync(
            path.join(templatesDir, 'ExampleTemplate.js'),
            "module.exports = class ExampleTemplate { constructor(config) { this.config = config; } };\n"
        );

        for (const file of [
            'ftue.page.js',
            'signin.page.js',
            'preferences.page.js',
            'home.page.js',
            'profile.page.js',
            'settings.page.js',
            'debug-tool.page.js',
        ]) {
            fs.writeFileSync(
                path.join(pageObjectsDir, file),
                'module.exports = class FixturePage { constructor(config) { this.config = config; } };\n'
            );
        }
    });

    afterEach(() => {
        delete global.browser;
        fs.rmSync(appRoot, { recursive: true, force: true });
    });

    test('loads app-owned templates, page objects and setup config namespaces', () => {
        const { TemplateClass, config } = TemplateRegistry.get('home', 'example', 'ios', appRoot);

        expect(config.appRoot).toBe(appRoot);
        expect(config.debug).toEqual({ settingsButton: '~Settings', debugToolButton: '~Debug' });
        expect(config.consent).toEqual({ selectors: { accept: '~Accept' } });
        expect(config.selectors).toEqual({
            screenPresenceSelector: '~home.loaded',
            platformSelector: '~ios.home',
        });
        expect(new TemplateClass(config).config).toBe(config);

        const setup = new TestSetup(config);
        expect(setup.ftuePage.config).toBe(config);
        expect(setup.debugToolPage.config).toBe(config);
    });

    test('reports missing app-owned page objects with their consumer path', () => {
        const { config } = TemplateRegistry.get('home', 'example', 'ios', appRoot);
        fs.unlinkSync(path.join(appRoot, 'apps/example/pageobjects/settings.page.js'));

        expect(() => new TestSetup(config)).toThrow(
            /Missing page objects.*apps\/example\/pageobjects.*settings\.page\.js/
        );
    });

    test('writes reports under the consumer repository', async () => {
        const manager = new ReportManager({
            platform: 'ios',
            deviceName: 'fixture',
            specFile: 'fixture.spec.js',
            projectDir: appRoot,
        });

        await manager.finalize();

        expect(manager.outputDir.startsWith(path.join(appRoot, 'reports'))).toBe(true);
        expect(fs.existsSync(path.join(manager.outputDir, 'assertions.json'))).toBe(true);
        expect(fs.existsSync(path.join(
            appRoot,
            'junit-results/ios',
            `run-${manager.run.runId}`,
            'junit.xml'
        ))).toBe(true);
    });

    test('passes custom consumer output roots through shared WDIO setup', async () => {
        global.browser = { sessionId: 'fixture-session' };
        const shared = core.createSharedWdioConf({
            projectDir: appRoot,
            reportsDir: 'custom-reports',
            junitDir: 'custom-junit',
        });

        await shared.before({
            platformName: 'iOS',
            'lt:options': { deviceName: 'fixture', app: 'lt://fixture' },
        }, ['/tmp/fixture.spec.js']);

        expect(global.browser.__reportManager.outputDir.startsWith(
            path.join(appRoot, 'custom-reports')
        )).toBe(true);
        await global.browser.__reportManager.finalize();
        expect(fs.existsSync(path.join(appRoot, 'custom-junit/ios'))).toBe(true);
    });

    test('exports the reusable Runway package surface', () => {
        for (const name of [
            'RunwayCollectionTemplate',
            'RunwayCollectionModelDetailsTemplate',
            'RunwayGalleryTemplate',
            'RunwayIOSAdReader',
            'RunwayAndroidAdReader',
            'CollectionDebuggerValidator',
            'CollectionModelAdValidator',
            'RunwayAdRenderingValidator',
            'RunwayContextualTargetingValidator',
            'RunwayGalleryAdValidator',
            'RunwayCollectionConfig',
            'RunwayCollectionModelDetailsConfig',
            'RunwayGalleryConfig',
        ]) {
            expect(core[name]).toBeDefined();
        }
    });

    test('resolves Runway defaults from the selected consumer app', () => {
        const cases = [
            [core.RunwayCollectionConfig.loadRunwayCollectionConfig,
                'runway-collection.ios.json'],
            [core.RunwayCollectionModelDetailsConfig.loadRunwayCollectionModelDetailsConfig,
                'runway-collection-model-details.ios.json'],
            [core.RunwayGalleryConfig.loadRunwayGalleryConfig,
                'runway-gallery.ios.json'],
        ];

        for (const [load, filename] of cases) {
            expect(() => load('ios', null, { appName: 'example', appRoot }))
                .toThrow(path.join(appRoot, 'apps/example/config', filename));
        }
    });
});
