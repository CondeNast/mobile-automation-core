# @condenast/mobile-automation-core

Shared mobile test automation framework for Condé Nast apps — WebdriverIO + Appium + LambdaTest.

Provides all reusable infrastructure so each brand repo (Wired, Vogue, GQ, …) only owns its own JSON config, thin page-object subclasses, and spec files.

---

## Table of Contents

- [What this package provides](#what-this-package-provides)
- [Publishing a new version](#publishing-a-new-version)
- [Consuming in an app repo](#consuming-in-an-app-repo)
- [Updating an app repo to a new version](#updating-an-app-repo-to-a-new-version)
- [Development workflow](#development-workflow)
- [Package structure](#package-structure)

---

## What this package provides

| Export | Purpose |
|--------|---------|
| `createSharedWdioConf(opts?)` | Returns the shared WebdriverIO config fragment (Jasmine, ReportManager hooks, `lambda-status`, screenshot-on-failure) |
| `TemplateRegistry` | Loads `components.json` + `app.json` + `app.<platform>.json`, auto-discovers app templates |
| `PlatformAdapterFactory` | Creates the right iOS/Android gesture + ad-reader adapter |
| `TestSetup` | 5-step orchestrator (FTUE → sign-in → debug tool → preferences → template) |
| `GamAssertionRunner` | Validates GAM payload per slot |
| `ReportManager` | Writes Allure + JUnit + assertions JSON |
| `DetailPanelTemplate` | Base archetype for bundle/article/gallery screens |
| `ListingPanelTemplate` | Base archetype for feed/listing screens |
| `NoAdPanelTemplate` | Archetype for screens with no ads |
| `VideoPanelTemplate` | Archetype for video screens |
| Base page objects | `BaseFtuePage`, `BaseSignInPage`, `BaseHomePage`, `BaseDebugToolPage`, `BaseProfilePage`, `BaseSettingsPage`, `BasePreferencesPage` |
| Helpers | `PrivacyConsent`, `SessionHealth`, `AdDebuggerOverlay`, `FormattedAdPayload` |

Full public API is exported from `index.js`. **Never import from `src/` directly.**

---

## Publishing a new version

### Prerequisites

- npm authenticated to GitHub Packages with `write:packages` scope
- Maintainer access on `CondeNast/mobile-automation-core`

### Step 1 — Authenticate to GitHub Packages (once per machine)

```bash
gh auth login -h github.com -s write:packages
export GITHUB_TOKEN=$(gh auth token)
```

Configure npm to use GitHub Packages for the `@condenast` scope:

```bash
# Check that .npmrc already contains this line; add it if not:
echo "@condenast:registry=https://npm.pkg.github.com" >> ~/.npmrc
echo "//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}" >> ~/.npmrc
```

If you see an SSO error after login:
1. Go to `github.com/settings/tokens`
2. Find the token → **Configure SSO → Authorize → CondeNast**

### Step 2 — Make your changes

Work on a feature branch. Never push directly to `main` — branch protection requires a PR.

```bash
git checkout -b feat/my-change
# ... edit files ...
git add <files>
git commit -m "feat: describe what changed"
git push -u origin feat/my-change
```

### Step 3 — Bump the version

Follow [semver](https://semver.org):

| Change type | Version bump | Example |
|-------------|-------------|---------|
| New export / backwards-compatible feature | **minor** | `1.0.1` → `1.1.0` |
| Breaking change to a public export | **major** | `1.1.0` → `2.0.0` |
| Bug fix, internal refactor | **patch** | `1.1.0` → `1.1.1` |

Edit `package.json` manually or use npm:

```bash
npm version minor   # or patch / major
```

### Step 4 — Update CHANGELOG.md

Add a new entry at the top of `CHANGELOG.md`:

```md
## v1.2.0 — YYYY-MM-DD

### Added
- One-line description of each new export or behaviour

### Fixed
- One-line description of each bug fix

### Breaking
- Description of any breaking change and what callers must update
```

### Step 5 — Open and merge a PR

```bash
gh pr create --title "feat: my change (v1.2.0)" --body "..."
```

Get it reviewed and merged into `main`.

### Step 6 — Publish from main

After the PR is merged, pull `main` and publish:

```bash
git checkout main
git pull origin main
npm publish
```

The `prepublishOnly` script prints the version being published as a sanity check. The package is published to `https://npm.pkg.github.com` (configured in `publishConfig`).

Verify the new version appears at:
`https://github.com/CondeNast/mobile-automation-core/packages`

---

## Consuming in an app repo

App repos declare the dependency in `package.json`:

```json
"dependencies": {
  "@condenast/mobile-automation-core": "^1.1.0"
}
```

An `.npmrc` at the repo root routes `@condenast` to GitHub Packages:

```
@condenast:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Install:

```bash
export GITHUB_TOKEN=$(gh auth token)
npm install
```

Import only from the public API:

```js
const {
    TemplateRegistry,
    PlatformAdapterFactory,
    TestSetup,
    GamAssertionRunner,
    ReportManager,
    createSharedWdioConf,
} = require('@condenast/mobile-automation-core');
```

---

## Updating an app repo to a new version

See the app repo's README for the exact command. The general pattern:

```bash
npm update @condenast/mobile-automation-core
npm run test:unit   # verify nothing broke
```

If the new version includes a **breaking change** (major bump), read the CHANGELOG entry for that version — it will list what callers must update before running `npm update`.

---

## Development workflow

```bash
# Clone
git clone https://github.com/CondeNast/mobile-automation-core.git
cd mobile-automation-core

# Install dev dependencies
npm install

# Run unit tests
npm test
```

There is no local Appium server needed to run unit tests — they are pure JS and test config loading, registry logic, and utilities only.

---

## Package structure

```
mobile-automation-core/
├── index.js                        ← public API (all exports live here)
├── src/
│   ├── core/
│   │   ├── BaseTemplate.js
│   │   ├── TemplateRegistry.js
│   │   ├── PlatformAdapterFactory.js
│   │   └── Page.js
│   ├── setup/
│   │   └── TestSetup.js
│   ├── templates/
│   │   ├── DetailPanelTemplate.js
│   │   ├── ListingPanelTemplate.js
│   │   ├── NoAdPanelTemplate.js
│   │   └── VideoPanelTemplate.js
│   ├── adapters/
│   │   ├── ios/   (IOSGestures, IOSAdReader)
│   │   └── android/ (AndroidGestures, AndroidAdReader)
│   ├── base-pageobjects/
│   │   └── Base*.js  (7 base classes)
│   ├── reporting/
│   │   ├── ReportManager.js
│   │   ├── GamAssertionRunner.js
│   │   ├── ExecutionLogger.js
│   │   └── RunContext.js
│   ├── validators/
│   │   └── *.js  (AdRendering, ContextualTargeting, IAS, Permutive, DebugInfo)
│   ├── helpers/
│   │   └── *.js  (PrivacyConsent, SessionHealth, AdDebuggerOverlay, …)
│   └── wdio/
│       └── createSharedWdioConf.js ← shared wdio config factory
├── CHANGELOG.md
└── package.json
```
