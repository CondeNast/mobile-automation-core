# Changelog

## v1.0.0 — 2026-12-08

### Initial release
- Extracted from `CondeNast/vogue-mobile-automation` `src/`
- `TemplateRegistry.get()` now accepts optional `appRoot` param (defaults to `process.cwd()`) — supports published package usage in brand repos
- All 4 archetypes: `ListingPanelTemplate`, `DetailPanelTemplate`, `NoAdPanelTemplate`, `VideoPanelTemplate`
- iOS + Android adapters: gestures, ad reader
- 9 validators: GAM, IAS, Permutive, Contextual Targeting, Ad Rendering, Debug Info, Runway variants
- `TestSetup`, `ReportManager`, all reporting writers
- 7 base page objects: SignIn, FTUE, Home, Profile, Settings, Preferences, DebugTool
