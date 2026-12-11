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

Publishing is fully automated via GitHub Actions — **you never run `npm publish` locally and no PAT is required**. The CI workflow (`publish.yml`) uses the built-in `secrets.GITHUB_TOKEN` that GitHub provides automatically to every workflow run.

### Prerequisites

- Write access to `CondeNast/mobile-automation-core`
- `gh` CLI installed (`brew install gh`) and authenticated (`gh auth login`)

### Step 1 — Make your changes on a feature branch

Never push directly to `main` — branch protection requires a PR.

```bash
git checkout -b feat/my-change
# ... edit files ...
git add <files>
git commit -m "feat: describe what changed"
git push -u origin feat/my-change
```

### Step 2 — Bump the version

Follow [semver](https://semver.org):

| Change type | Version bump | Example |
|-------------|-------------|---------|
| Bug fix, internal refactor | **patch** | `1.1.0` → `1.1.1` |
| New export / backwards-compatible feature | **minor** | `1.1.1` → `1.2.0` |
| Breaking change to a public export | **major** | `1.2.0` → `2.0.0` |

```bash
npm version patch   # or minor / major
```

This updates `package.json` and creates a local commit. Do **not** push the tag yet.

### Step 3 — Update CHANGELOG.md

Add a new entry at the top of `CHANGELOG.md`:

```md
## v1.1.1 — YYYY-MM-DD

### Added
- One-line description of each new export or behaviour

### Fixed
- One-line description of each bug fix

### Breaking
- Description of any breaking change and what callers must update
```

Commit the CHANGELOG update:

```bash
git add CHANGELOG.md
git commit -m "chore: update CHANGELOG for v1.1.1"
git push origin feat/my-change
```

### Step 4 — Open and merge a PR

```bash
gh pr create --title "feat: my change (v1.1.1)" --body "..."
```

Get it reviewed and merged into `main`.

### Step 5 — Tag the release (triggers publish)

After the PR is merged:

```bash
git checkout main
git pull origin main
git tag v1.1.1          # must match the version in package.json
git push origin v1.1.1
```

Pushing the tag triggers the `publish.yml` GitHub Actions workflow. Watch it at:
`https://github.com/CondeNast/mobile-automation-core/actions`

The workflow runs unit tests and then publishes to GitHub Packages using `secrets.GITHUB_TOKEN` — no PAT needed.

### How to check the current published version

Before starting work, confirm what version is currently live:

```bash
export GITHUB_TOKEN=$(gh auth token)
npm view @condenast/mobile-automation-core version
```

To see all published versions:

```bash
export GITHUB_TOKEN=$(gh auth token)
npm view @condenast/mobile-automation-core versions --json
```

Or check the GitHub Packages page:
`https://github.com/CondeNast/mobile-automation-core/packages`

---

### Step 6 — Confirm the package is live

Once the workflow is green, the new version appears at:
`https://github.com/CondeNast/mobile-automation-core/packages`

App repos (Wired, GQ, etc.) can now install the new version — see [Updating an app repo to a new version](#updating-an-app-repo-to-a-new-version).

> **Why not `npm publish` locally?**
> GitHub Packages always requires auth to publish. The `publish.yml` CI workflow uses `secrets.GITHUB_TOKEN` (a short-lived token GitHub generates automatically per workflow run). Running `npm publish` locally would require a Personal Access Token with `write:packages` scope, which is unnecessary overhead when the CI flow works out of the box.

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
