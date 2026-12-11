# Changelog

## v1.3.0 — 2026-12-11

### Added
- Consumer-repository contract tests covering app-owned templates, page objects, config namespaces, and report output.
- Public exports for the Runway templates and config loaders.
- Optional `appRoot`, report, and JUnit output roots for package consumers.

### Fixed
- Resolve brand page objects from the consuming repository instead of the installed package directory.
- Propagate `debug` and `consent` namespaces through `TemplateRegistry`.
- Write reports, JUnit files, and failure screenshots under the consuming repository.
- Resolve Runway configuration from the selected app and app root instead of hardcoding Vogue paths.

## v1.1.0 — 2026-12-09

### Added
- `createSharedWdioConf(opts?)` — factory that returns the shared WebdriverIO config fragment (Jasmine, ReportManager hooks, `lambda-status` LambdaTest session update, `beforeTest`/`afterTest` screenshot-on-failure). App repos spread this into their own `wdio.conf.js` and add only their LambdaTest capabilities. Accepts `{ reportsDir, specsGlob }` for customisation.

## v1.0.0 — 2026-12-08

### Initial release
- Extracted from `CondeNast/vogue-mobile-automation` `src/`
- `TemplateRegistry.get()` now accepts optional `appRoot` param (defaults to `process.cwd()`) — supports published package usage in brand repos
- All 4 archetypes: `ListingPanelTemplate`, `DetailPanelTemplate`, `NoAdPanelTemplate`, `VideoPanelTemplate`
- iOS + Android adapters: gestures, ad reader
- 9 validators: GAM, IAS, Permutive, Contextual Targeting, Ad Rendering, Debug Info, Runway variants
- `TestSetup`, `ReportManager`, all reporting writers
- 7 base page objects: SignIn, FTUE, Home, Profile, Settings, Preferences, DebugTool
