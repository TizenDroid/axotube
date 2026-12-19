# Contributing to AxoTube

Thanks for contributing! AxoTube is modular across Samsung Tizen, LG webOS, and Android TV — you do not need to work on platforms you don't use.

## Pull Request Guidelines

- **Target branch:** Open PRs directly against `main`.
- **Keep PRs focused:** One feature or bug fix per PR, kept as small as practical.
- **Issues:** No need to open an issue first for small fixes or single-feature PRs. For larger architectural changes, a quick issue or discussion helps avoid overlapping work.
- **Commit style:** No strict format required — clear, descriptive commit messages are enough.
- **Built artifacts (`dist/`):** You don't need to rebuild or commit `dist/` manually unless you want to; maintainers can refresh release bundles when cutting a release.
- **Version bumps:** Leave `package.json` version unchanged in PRs — maintainers bump versions and tag releases.

## Working on Samsung / Tizen Only

If you're porting or testing Samsung Tizen features, you only need to touch:
- `mods/` (client features, UI, `mods/core/featureRegistry.js`, `mods/platforms/tizen/`)
- `service/` (background proxy, SDB/CDP, updater, diagnostics)
- `standalone/` (`.wgt` splash screen and `config.xml`)
- `settings-manifest.json` (if adding a new setting)

## Key Compatibility Rules

CI runs `npm run lint` and `npm test` on every PR:

1. **`service/` must be strict Node 4.4.3 ES5** (`var`, `function`, no `let`/`const`/arrows/template literals/`async`).
2. **`mods/` and `standalone/index.html` must stay Chromium 47+ safe** (no CSS `inset`, `gap`, `clamp()`, `backdrop-filter`, or `:has()`).
3. **Settings live in `settings-manifest.json`** — run `npm run build` after editing it to regenerate `config-schema.json` and generated UI files.
4. **Use shared buses in `mods/`** — use `scheduleInterval` from `mods/shared/scheduler.js` and `subscribeRoute` from `mods/shared/eventBus.js` rather than raw polling timers or `hashchange` listeners.

For the full list of invariants and architecture details (also useful if you use an AI coding agent), see [AGENTS.md](./AGENTS.md).

## Version Naming & Release Notes

AxoTube follows **Semantic Versioning** (`MAJOR.MINOR.PATCH`) with `v`-prefixed tags (`v1.86.4`):
- **Patch (`1.86.x`):** Bug fixes, TV firmware quirks, and doc/test updates.
- **Minor (`1.x.0`):** New features or larger platform reliability overhauls.
- **Major (`x.0.0`):** Major architectural rewrites.

When cutting a release, maintainers add a `## vX.Y.Z` section to `CHANGELOG.md` before pushing the `vX.Y.Z` tag. The release workflow publishes those notes in the GitHub Release body (below `TBI_METADATA` for TizenAppManager and above GitHub's auto-generated PR list).

## Local Checks

```sh
npm run lint
AXOTUBE_SKIP_PLAYWRIGHT=1 node --test tests/*.test.cjs
npm run build:standalone   # Optional: test Samsung WGT bundle build
```
