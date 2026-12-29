# CLAUDE.md — Charging Network Simulator (CNS)

Shared conventions for **all** Claude sessions on this project. This file is
version-controlled and loaded by every session/worktree, so it is the single
source of truth for cross-session coordination. Put anything that affects more
than one session **here**, not in per-session memory (memory is keyed per
directory and is NOT shared correctly between worktrees).

## Parallel sessions: one git worktree per role

Multiple Claude sessions work on CNS at once. To stop them colliding in a shared
checkout, **each session works in its own git worktree** — a separate directory
on its own branch, sharing the same `.git` history.

| role | directory | branch | owns |
|------|-----------|--------|------|
| **desktop / backend** | main project dir | `main` (trunk) | `sim.py`, `app.py`, `static/scheduler.js`, `static/report.js`, `static/settings.js`, `static/ui/*`, desktop `templates/desktop.html`, `static/desktop.css`, PDF report, `tests/` |
| **mobile** | `../cns-mobile` | `mobile` | `/m/` route, `templates/index_mobile.html`, `static/mobile.js`, `static/mobile.css` |

```bash
git worktree list                          # see all worktrees
git worktree add -b mobile ../cns-mobile main   # create the mobile worktree
git worktree remove ../cns-mobile          # tear it down later
```

Add more roles the same way (`../cns-<role>` on branch `<role>`). For many
parallel tasks, prefer one orchestrator session dispatching worktree-isolated
subagents over many human-driven sessions.

## Rules of the road

1. **Stay in your lane.** Edit/stage/commit ONLY your role's files. If files
   outside your role show as modified in `git status`, they belong to another
   session — leave them unstaged; never commit or revert them.
2. **Communicate through git, not relayed prose.** Coordinate via branch names,
   commit messages, and PR descriptions. Shared facts go in this file.
3. **Integrate one branch at a time** (ff-merge or PR to `main`/`origin/main`).
   Before a PR, verify `git diff --stat main..HEAD` shows ONLY your role's files
   — a squash that contains another role's commits is how work gets clobbered.
4. **Check conflict direction before resolving.** `git diff <base> <other>` +
   grep for a known marker (e.g. `fleetPowers`) to see which side is newer.
   Never apply keep-ours/keep-theirs blindly.
5. **Snapshot before destructive ops** — `git branch backup/<tip>` before any
   reset/merge.
6. **Re-check state before branch ops** — HEAD/branches move under you in a
   shared repo; run `git status` + `git log --oneline --all --decorate` first.

## Running the app

- Desktop: `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib ./venv/bin/python app.py` → http://127.0.0.1:5055
- Mobile review: `PORT=5056 DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib ./venv/bin/python app.py` → http://127.0.0.1:5056/m/
- Each worktree runs its own server from its own files (no shared-template cache surprises).
- Edits to `static/*.js` need a browser reload; template edits also need a server
  restart (Flask debug is off, so Jinja caches compiled templates).
- Test suite: `PY=/abs/path/to/venv/bin/python bash tests/run_all.sh` (the worktrees
  have no venv). The Python layer needs `pip install -r requirements-dev.txt` once
  (pandas, used only by the offline CSV regeneration scripts and `tests/test_alternates.py`).

## Desktop shell

`/` and `/s/<slug>` serve `templates/desktop.html` (the former `/v2`, which now
redirects). The classic `templates/index.html` is no longer served: only the
`tests/ui` harness reaches it, at `/classic` with `CNS_CLASSIC=1`, as the reference
of its parity checks. Don't add features there. Phones still get `/m/`.

## Data

- `data/` is gitignored. `chargers.json` is a tracked catalog; `planes.json`
  is retired (see below).
- **Aircraft catalog lives in Notion.** `notion_sync.py` writes
  `data/planes.generated.json`, the only catalog `sim.py` loads; `planes.json`
  is retired. `NOTION_CATALOG_PLAN.md` (repo root — `docs/` is gitignored,
  don't move it there) is the design record — read it before touching
  catalog code.
- **Local dev servers run the Notion catalog too.** The three `CNS_NOTION_*`
  secrets live in `~/.config/cns/notion.env` (mode 600, never in the repo).
  Each checkout has its own `data/`, so sync each one you serve from:
  `set -a; . ~/.config/cns/notion.env; set +a; ./venv/bin/python notion_sync.py`.
  Running servers pick the new file up on their next request.
- **Tests never read `data/`.** `CNS_PLANES_FILE` pins the tracked
  `tests/fixtures/planes.fixture.json` (`tests/_helpers.py`, `run_all.sh`), and
  `run_all.sh` starts its own fixture-catalog server on :5098 for the API tests,
  golden check and DES gate. The `tests/ui` browser harness is the exception: it
  runs against a real server, so it sees whatever catalog that server has.

## Rules the features depend on (details in `FEATURES.md`)

- **Share links are untrusted.** Only `static/buildshare.js` (`cleanBuild`, `cleanRoute`, `cleanStored`) lets a link in: a new field must be
  added there. Every stored value printed as HTML goes through `UI.esc`.
- **A charger has a purpose** (`airports/airport_chargers.json`, `live`): only `use: aircraft` may ever read as an aircraft charger.
- **A plan uses the charger that stands at the airport**, with its live power; another one only by the user's choice, an assumed one only where none is known.
  Which chargers an airport has is decided in `CNSDemand.fleetIds` only. A trip or link without `rule: 'site'` is older and keeps its numbers: never rewrite
  `tests/goldens/old-networks.golden.json`.
- **`/catalog` is public.** `catalog_page.PUBLIC_FIELDS` is a whitelist; the `source` notes never leave the server. What is typed in Notion is public
  within one sync.
- **NOAA: 10 seconds between two forecast fetches** from one address, for scripts too. Never fetch weather per user.
- **A forecast is one day:** no figure per year while `CNSWeather.dayOnly(trips)` is true.
- **A visit** is `tripType: 'training'` plus `visit: true`: check `visit` first, everywhere.
- **One place per factor:** practice margin and wind in `flight-model.js`/`windLeg`, winter in `effectiveChargePower`/`usableFraction`, revenue in
  `UI.network.revOf`. A factor that changes numbers is named in the PDF and the workbook (`CNSReport._factors`).
- The practice margin is off by default; switching the default on changes every old share link.

## Guided tour

The onboarding tour lives in `static/ui/tour.js` (Driver.js). Step content +
side-effects are the steps array; tour CSS is in `static/desktop.css`. Each step anchors to a DOM selector, so app
markup changes can silently break it.

- **Detect drift:** `CNSUI.tour.check()` in the browser console lists every step's
  anchor + whether it resolves; the tour also console-warns (`[CNSTour] …`) at
  startup for any missing static anchor. (`#folder …` anchors only resolve
  mid-tour once the demand drawer renders — expected to read missing before then.)
- **Refresh it: run `/update-tour`** (`.claude/commands/update-tour.md`),
  ideally in a fresh, tour-focused session. It reconciles each step's anchor +
  copy with the current UI and re-verifies by replaying the tour in the browser.
  The `.claude/` command is gitignored (local only); this section is the tracked,
  shared source of truth for the process.
