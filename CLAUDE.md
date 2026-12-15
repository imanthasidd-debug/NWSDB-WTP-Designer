# NWSDB WTP Designer – guide for Claude Code

Windows 10/11 desktop application (Electron 44.7, fully offline) that designs a conventional water treatment plant
for the National Water Supply & Drainage Board (NWSDB), Sri Lanka: demand → source → intake → coagulation → rapid mix
→ flocculation → sedimentation / DAF → filtration → disinfection → stabilisation → storage & pumping → residuals →
hydraulic profile → structures → site layout → power → cost estimate → water-quality compliance → report, Excel,
A3 drawings (PDF / DXF / SVG) and operation & maintenance tools. See `README.md` for the user-facing feature list and
version history.

## Owner's standing rules (do not break)
- **Developer credit** "Developed by Eng. Imantha Dilshan" (`src/ui/brand.js` `CREDIT`) appears **only** in
  Library → Help & methods (About card) and Settings → About. Nowhere else (no splash, dashboard, outputs, dialogs).
- **No document names as branding.** Do not show the names of the NWSDB design manuals or the rate book prominently
  (splash, dashboard, page header subtitles, sidebar titles). Clause citations belong in calculation sheets, the
  "Source" column of checks, BOQ references, card captions, the report reference list and Help & methods.
- **The organisation logo is fixed.** The built-in NWSDB logo (`src/ui/logo.js`, `assets/`) cannot be replaced by
  users; there is no logo setting. Do not add one.
- **Engineering content follows NWSDB Design Manuals D2 (1989) and D3 (2020), SLS 614:2013 and the current NWSDB
  rates.** Every rule cites its clause; where the manual is silent, say so and use stated good practice.
- **Never commit licence secrets.** The Ed25519 private signing key and the "Licence Key Generator" HTML are kept by
  the owner outside the repo (`.gitignore` blocks them). The same key signs rate packs (`scripts/ratepack/`), with a
  different signed prefix so the two cannot be swapped. Keep this repository **private**: `electron/licence.js`
  contains the HMAC secret of the trial records. Accepted risk: the secret ships inside the (minified, asar-packed,
  fused) trial edition, so a determined user could forge a longer trial on their own PC; full licences cannot be
  forged (Ed25519). If this matters, move trial records to signed server-issued tokens.
- Plain, short English in the UI (users are NWSDB engineers and operators).

## Commands
```
npm install                      # devDependencies: d3, jszip, katex, three, esbuild, electron, electron-builder
npm run build                    # node build/build.mjs → dist/ (renderer bundle, CSS, KaTeX fonts, icons)
npm start                        # build + run in Electron
npm test                         # engine checks (hand calculations, D2/D3, rates) + old project files + scaling + built plants
npm run lint                     # ESLint (must be clean)
npm run typecheck                # TypeScript checkJs of src/core and src/engine (must be clean)
npm run format                   # Prettier (format:check in CI); data tables, CSS, HTML and Markdown are not formatted
npm run check                    # lint + typecheck + format:check + test – what the GitHub "Checks" workflow runs first
```
Test suites (`npm test` runs them all): `test/engine.test.mjs` (390 checks without the licence key; also the 3D plant's inputs `specOf` for every sample),
`test/fixtures.test.mjs` (42 projects saved by v1.1.0–v1.9.0 must open, calculate without errors and match
`test/fixtures/golden.json` – after an intended engine change review the printed differences, then run
`node test/fixtures.test.mjs --update`; also the file format: migrations, newer files, results snapshot),
`test/scaling.test.mjs` (every sample at 500–200,000 m³/d: no errors, totals never shrink with flow, results are plain
data), `test/contract.test.mjs` (a design step reads only earlier steps, changes no inputs / criteria / DEFAULTS;
`@tarikjabiri/dxf` pinned at 2.10.1), `test/files.test.cjs` (electron/files.js: safe save, autosave writer, known
files, backup limits), `test/ratepack.test.mjs` (rate-pack signatures with a throwaway key, what a pack may change,
same results on screen thread and worker), `test/motion.test.mjs` (animated plant follows the design physics),
`test/drawings.test.mjs` (drawing checks on every sample × variant, and
that they catch errors), `test/plants.test.mjs` (built-plant validation, see `test/plants/README.md`;
only a template so far).
Animated plant (`draw/pfd.js` + `draw/motion.js`): every timed motion is a pure function of plant time from the
design results (`motionModel`: settling by overflow rate and calculated removal, floc growth over the flocculation
time, filter level along `hlCurve` then air scour / backwash minutes, contact time, reservoir mass balance); one
clock per diagram (`animatePFD`: time scale `TIME_SCALES`, pause / step / replay, stops off screen); anything not
at time scale is labelled Illustrative. Physics checked by `test/motion.test.mjs`. Settings: `motion`
(auto / reduce / full → `html[data-motion]`), `animQuality`, `timeScale`. Navigation: `navigate(page)` keeps a
Back / Forward history (`goBack` / `goForward` in `store.js`); command palette `palette.js` (Ctrl+K / Ctrl+F),
items from `paletteItems()` in `app.js`; F5 = `recalcNow()`.
Renderer conventions for desktop use: long jobs go through `busy(label, fn)` (`dom.js`); CSV through `csvText(rows)`
(`results.js`, UTF-8 BOM for Excel); opening a project from outside (Explorer, drop, recent) asks `confirmDiscard()`
first; paths of dropped files are read in the preload (`webUtils.getPathForFile`) and checked in main.
Optional checks (need Playwright + Chromium, run `npm run build` first):
```
# optional: WTP_TEST_OUT=<dir> (output folder), CHROMIUM_PATH=/opt/pw-browsers/chromium (when the Python Playwright
# version does not match the installed browser)
python3 test/functional.py       # drives the UI: samples, forms, navigation
python3 test/exports.py          # report PDF, Excel, drawings ZIP, project save/reopen
node test/dxf-export.mjs <dir> && python3 test/validate_dxf.py <dir>   # all drawings as DXF + SVG (needs ezdxf)
python3 test/validate_pdf_scale.py <dir>/WTP-2026-001-A3-drawings.pdf  # after electron.test.cjs: A3 + 100 mm bar
PLAYWRIGHT_PATH=… ELECTRON_PATH=… node test/electron.test.cjs <dir>      # real Electron: bridge, PDF export (Linux: Xvfb)
PLAYWRIGHT_PATH=… ELECTRON_PATH=… xvfb-run -a node test/electron-desktop.test.cjs <dir>   # worker, autosave, crash
                                 # recovery, backups, log, diagnostics (uses its own HOME in <dir>)
WTP_LICENCE_PRIVATE_KEY=<path> npm test                                 # also runs the licence-key tests
```
Packaging (Windows ZIP with installer scripts, built on Linux without wine):
```
ELECTRON_ZIP=<electron-v44.7.0-win32-x64.zip> bash scripts/package-win.sh                 # full edition
ELECTRON_ZIP=… TRIAL_DAYS=30 bash scripts/package-win.sh                                  # trial edition
```
Each edition takes ~2 min; run them as separate commands. Both editions are packed into `resources/app.asar` with
Electron fuses `000001011` (no RunAsNode / NODE_OPTIONS / --inspect, app only from asar). Release files (~160 MB
each) belong in GitHub Releases, not git: pushing a tag `v<version>` runs `.github/workflows/release.yml` – ZIPs on
Linux, `Setup.exe` from `installer/wtp-designer.iss` (Inno Setup 6) on windows-latest, then on Windows: silent install
(path with spaces + Sinhala/Tamil), `--self-test`, association and uninstall checks for both Setups and the ZIP
installer (PowerShell 5.1), checksums, draft release. A push touching packaging / `electron/` runs the same without a
release. Keep the Inno `AppId` {262E430D-CF1B-4E2A-8E67-5A2799DD5854} forever. Installer scripts must stay ASCII
(Windows PowerShell 5.1 reads .ps1 files without a BOM as ANSI). Optional signing: secrets `WTP_SIGN_PFX_BASE64` /
`WTP_SIGN_PFX_PASSWORD`.
Self-test of a build: `"NWSDB WTP Designer.exe" --self-test=<out.json>` (Linux: `xvfb-run -a electron --no-sandbox .
--self-test=<out.json>`): hidden window, `src/ui/selftest.js` (samples, worker, every page, report, PDF, Excel,
drawings, safe save on a Unicode path), exit 0 / 1; never writes crash recovery, backups or recent files.

## Architecture
- `src/core/` – pure data & maths: `water.js` (properties, carbonate chemistry), `criteria.js` (criteria library,
  ranges, `evaluate`), `calc.js` (`Calc` logger: `section/step/check/flag/text/note`), `d2.js`, `d3.js` (manual tables,
  errata), `standards.js` (SLS 614 parameters), `srilanka.js` (districts, climate), `ratebook.js` (+ `ratebook.data.js`
  2025 book, `ratebook2026.data.js` 2026 circular).
- `src/engine/` – one pure module per design step: `export const DEFAULTS`, `export function compute(inp, ctx)` using
  `ctx.res` (earlier results) and `ctx.crit`; returns values plus `...calc.result()` (steps, checks, notes).
  Order is `MODULES` in `src/engine/index.js` (`computeAll(project)`); a module may only read modules before it.
- `src/ui/` – vanilla JS DOM (`dom.js` `h()`), schema-driven forms (`form.js`), d3 charts (`charts.js`), pages in
  `src/ui/pages/*.js` registered in `pages/registry.js` (`{id, title, sub, icon, group, mod, fields, render(r)}` or
  `layout: 'full'` + `renderFull()`), store/undo/autosave (`store.js`), report (`report.js`), Excel (`xlsx.js`),
  O&M manual (`ommanual.js`), drawings in `src/ui/draw/` (`units.js` primitives, `views.js` `drawingGroups(r)`,
  `iso.js`/`view3d.js` 3D, `views3d.js` 3D views of aerator, rapid mixer, thickener, drying beds, pump house and the
  buildings (cut away), `sheet.js` A3 sheet with the NWSDB title strip (one layout for SVG and DXF), `render.js`
  SVG, `dxf.js` DXF). Every structure's drawing set ends with
  its 3D view (`V('iso', …)`); append new views at the end so existing drawing numbers do not change.
- `src/ui/live3d/` – live 3D plant at the top of the Dashboard (three.js, WebGL): `model.js` `specOf(r)` (the numbers the
  model is built from; it is rebuilt only when this changes) + `buildPlant()` (geometry from `r.layout`, unit results and
  `r.hyd` levels), `materials.js` (canvas textures, no image files), `viewer.js` (one persistent viewer, re-used on every
  dashboard render; follows the `motion` / `animQuality` settings via `reducedMotion()`; recovers from a lost WebGL
  context; falls back to `mount3D` without WebGL), `info.js` (info panel, steps, tour text, page per unit). Its motions
  are illustrative (the timed physics is in `draw/pfd.js`). `electron/main.js` enables SwiftShader so blocked GPUs
  still get WebGL. It sits beside the summary card in `.dash-top` (`outputs.js`); the home view (`HOME_DIR`) frames the
  `FOCUS` units (inlet → contact tank) for the canvas size (`fitView`, also used by the `VIEWS` menu); labels start
  off; view bar `.p3-nav` (zoom / turn / tilt: click = step, hold = continuous; keys arrows, Shift+arrows, + / −, Home).
  Particles use `M.flowParticles` (per-particle `aSize` / `aAlpha`; flow looks 'floc' and 'settle'); dosing drips in
  `dose()`; wind sway is a vertex-shader edit of `M.palm` / `M.leaf`. It draws only when something moves or changed
  (`state.dirty`), not at all while `.busy-bg` is shown, and on slow (software) graphics waits twice a frame's cost
  between frames – keep it that way or the browser export test (`test/exports.py`) times out in CI.
- `src/engine/worker.js` – calculation worker (built to `dist/engine.worker.js`). `store.js` sends delayed (typing)
  recalculations there and drops stale replies; immediate changes, undo/redo and project loads calculate on the
  screen thread, as does everything when a worker cannot start (browser from disk).
- `src/ui/diag.js` – error log (`logError`, once per distinct error) and `diagnosticsText()`; `src/ui/version.js` –
  `VERSION` / `APP` from the build.
- `electron/` – `main.js` (window, file dialogs, PDF via `printToPDF` (`renderPDF`), IPC through `handle()` / `on()`,
  which answer only the program's own page; the window never navigates (`will-navigate` blocked); crash / hang
  dialogs with reload; window bounds and last folders in `window-state.json`; `--self-test`). Data: the trial
  licence stays in Electron's userData (roaming); everything else in `LOCAL_ROOT` =
  `%LOCALAPPDATA%\NWSDB WTP Designer` on Windows (userData elsewhere): `Recovery/` autosave.json, `Backups/<project>/`
  (20 per project, folder ≤ 500 MB, projects unused for a year removed), `Logs/wtp.log`, `Rates/` rate packs,
  `known-files.json` (also File → Recent projects), `Session/` (Chromium session data incl. the settings in Local
  Storage); moved (Local Storage: copied) from the roaming folder once by `files.migrateData`. `files.js` (no Electron: safe save `saveProjectFile` →
  `.saving` + fsync + `.bak` + rename, `coalescedWriter` for autosave, `knownFiles` = the only paths the window may
  save to without the Save dialog + external-change check, `pruneBackups`), `ratepack.js` (verify / sign / load
  `.wtprates`), `keys.js` (owner's public Ed25519 key), `preload.js` (`window.wtp` bridge), `licence.js` (trial edition
  only: trial records, machine ID, Ed25519 licence keys).
- Project file format (`store.js`): `schema` = number of the last entry of `MIGRATIONS` applied (files of v1.9 and
  earlier: worked out from their flags d2 / rb2025 / rb2026, which are still written for older versions). To change the
  format, append a migration – never edit or reorder old ones – and add fixture files. `projectFileText()` writes
  `savedWith`, `schema` and `issued` (key results + rates id, `issuedSnapshot` in `engine/chain.js`); on opening,
  `compareIssued` shows results that moved by more than 0.5 % and files from a newer version get a warning. Keep KPI
  labels in `KPI_DEFS` stable (they key the snapshot).
- Rate packs: `src/core/ratebook.js` `applyRatePack` runs while the module loads (before any engine DEFAULTS read a
  rate) with the pack from `window.wtp.ratePack` (screen) or the worker's name (worker, set in `store.js`); only
  `RATE_PATHS` / `RATE_SCALES` can change; `RATES` = rates in use (id saved in projects, shown in Settings, diagnostics,
  report). The worker reports its rates id and is not used if it differs. Signing: `scripts/ratepack/sign-rates.mjs`.
- `src/ui/edition.js` – full / trial / restricted / licensed behaviour in the renderer (`canEdit`, `canExport`,
  licence dialog). Browser test of trial states: `dist/index.html?trial=N` (N = 0 → restricted mode).

## Conventions and pitfalls
- Form fields: `{ k, l, u, t: 'sel'|'bool'|'text'|'date'|'table'|'custom'|'help', auto, autoVal(r), show(i, r), note, sec }`.
  A field placed after a `{ sec, show }` header is hidden together with that section.
- Inputs are merged with `DEFAULTS`; test "is default" by comparing with `DEFAULTS`, not with `undefined`.
- `0` in a numeric input usually means "auto" (value computed by the engine and shown as `auto = …`).
- Never put functions in engine results – they are saved, exported and sent from the worker (`structuredClone`);
  the scaling test enforces it. Read raw-water values with `qGet(q, key, i)` / `qWorst(q, key)` from
  `engine/quality.js`.
- Use `n()` from `calc.js` only inside LaTeX; plain text uses `fmt()`.
- NWSDB CAD practice (from an RSC working drawing): dimension labels in whole millimetres without a unit; levels in
  metres with two decimals (`lvl()`). Drawing primitives (`draw/units.js`): `Dm(x1, y1, x2, y2, off, text?)` is
  associative – the value is measured (`{d}` placeholder; a text holding the measured value becomes a template; any
  other typed value is flagged `override`); `Lv(x, y, label, z = y)` carries the level `z` in m MSL and makes its
  text from it. A section drawn from its own floor (y = 0) gets its levels with `atDatum(dw, hydraulicWL)` (anchor:
  the TWL/WL mark). Tag plan areas checked against the design with `{ q: 'sed.tank' | 'filt.bed' | 'ct.pass' |
  'cwr.comp' | 'filt.ssf' }`. `draw/check.js` `checkDrawings(r, setup)` must stay at 0 failures for every sample
  (`test/drawings.test.mjs`); `draw/datatable.js` = design data of unit sheets. Sheets (`sheet.js`): `sheetFit(dw)`
  fits at the printed text size (`TEXT_MM` 3.5, `MIN_TEXT_MM` 2.5), standard `SCALES` only, 100 mm calibration bar
  (checked in the PDF by `test/validate_pdf_scale.py`). DXF (`dxf.js`, `@tarikjabiri/dxf` pinned): AutoCAD
  2007, `$INSUNITS` 4, layer table `DXF_LAYERS` with line weights (monochrome.ctb plotting), CENTER2 / HIDDEN2,
  styles SANS / SANS BOLD / NIRMALA, dimensions exploded on DIM, material hatching as clipped line work (the
  library's built-in patterns are simplified and rotate shared data – use only SOLID from it). `test/validate_dxf.py`
  audits every DXF with ezdxf.
- Rate Book: replaced tables come from `scripts/ratebook/rb2026.py`; all other sections are the 2025 data × the
  circular's factors (`ADJ` in `ratebook.js`); every reference string says "(2025 × f)". Cost estimate follows the
  Table 1 format of Annex 13 (SSCL = Sub Total 3 / 97.5 × 2.5, VAT 18 % of Sub Total 4).
- Projects (`.wtpd` JSON) are migrated in `store.js` `normalise()`; keep old files opening.
- After changing engine behaviour, add checks to `test/engine.test.mjs` and keep all sample projects at 0 failing checks.
- Bump `package.json` (the installers take its version: `package-win.sh` writes it into install.ps1, the workflow
  passes it to Inno Setup); add a README "Version x.y" section. The UI reads
  the version from `src/ui/version.js` (`VERSION`, `APP`), injected from `package.json` by `build/build.mjs` – never
  hard-code "v1.x" in the UI, reports or drawings.

## Reference notes
`docs/` holds the extraction notes made from the NWSDB manuals and rate book (D2 rules, D3 rules, D3 extraction notes,
Rate Book 2025 summary). Use them to cite clauses; confirm against the printed manuals when in doubt.

## Open items (owner's backlog)
Test on real Windows PCs (CI now installs and self-tests on windows-latest; still try office PCs, AV, roaming
profiles); validate against 2–3 built NWSDB plants (harness ready in `test/plants/`, needs as-built
figures); decide whether auto route selection should avoid direct filtration when its own filter checks fail (rural
sample above 2,500 m³/d: D3 §5.9.11 allows it at 18 NTU but runs are 5.5 h at monsoon peak); code signing (pipeline ready – needs a certificate); user guide; MSI for Group Policy / Intune if IT asks; Excel sheets for the O&M tools; pipe & valve schedules and filter pipe gallery; more NWSDB sample drawings to confirm the CAD
set-up (taken from one RSC sample; associative DIMENSION entities if wanted); in-plant booster pumps (D3 p 6-43); surge analysis; licence
register / expiring keys; Sinhala / Tamil UI. To confirm: Annex 13 "Sub Total 2" wording, escalation base 2026,
CEB tariff (June 2025 still used).
