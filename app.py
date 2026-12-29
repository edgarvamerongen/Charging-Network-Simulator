import base64
import contextlib
import gzip
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone

try:
    import fcntl            # POSIX only; absent on Windows dev boxes
except ImportError:
    fcntl = None

from urllib.parse import quote
from flask import (Flask, render_template, request, jsonify, send_from_directory,
                   url_for, Response, redirect, make_response, session, abort, send_file)
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash
from sim import Simulator, haversine
import report
from report import generate_pdf
from spreadsheet import generate_xlsx
import shares
import airport_resolver
import flight_import
import notion_sync
import catalog_page
import charger_status
import weather
import airport_weather

app = Flask(__name__)
# Behind the local reverse proxy (Caddy on the VPS) every request reaches gunicorn
# from 127.0.0.1 — trust ONE hop of X-Forwarded-For/-Proto so the brute-force
# throttle buckets REAL client IPs (otherwise one bad actor's 8 failures lock the
# login for every visitor) and the auth log records who actually knocked. Opt-in
# via env: forwarded headers must never be trusted when the app is exposed directly.
if os.environ.get('CNS_BEHIND_PROXY') == '1':
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
# Anchor catalog/data loading to this file's directory, not the process cwd —
# otherwise planes.json/chargers.json/airports are read relative to wherever the
# server happens to be launched from (e.g. a parent worktree), serving stale data.
simulator = Simulator(base_dir=os.path.dirname(os.path.abspath(__file__)))

# Short shareable-link store (SQLite at data/shares.db). Idempotent table
# create at import so every gunicorn worker is ready; see shares.py.
shares.init_db()


@app.before_request
def _refresh_catalog():
    """Pick up an out-of-band notion_sync.py run (data/planes.generated.json
    changed) without a restart — each gunicorn worker notices on its next
    request. Cheap mtime stat; see Simulator.maybe_reload_planes()."""
    simulator.maybe_reload_planes()

# ---------------------------------------------------------------------------
# Authentication & hardening
# ---------------------------------------------------------------------------
# The app is publicly reachable, so it sits behind a single shared password
# (one client + a handful of trusted friends — no per-user accounts needed).
# Configure it via the environment so no secret is ever committed:
#
#   CNS_PASSWORD_HASH  preferred — one or more werkzeug hashes, comma-separated
#                      (one per password; any of them logs in). Generate one with:
#                      python -c "from werkzeug.security import generate_password_hash; \
#                                 print(generate_password_hash('your-password'))"
#   CNS_APP_PASSWORD   fallback — the plaintext password (kept only in the
#                      service environment, e.g. a systemd EnvironmentFile).
#   CNS_SECRET_KEY     signs the session cookie; set a stable random value so
#                      logins survive restarts. Falls back to an ephemeral key.
#   CNS_INSECURE_COOKIES=1   send the session cookie over plain HTTP (local dev
#                            only; production is HTTPS via Cloudflare/bhosted).
#
# When NEITHER password var is set, auth is DISABLED (open app) and a loud
# warning is logged — this keeps local dev and the offline test suite working
# unchanged, but means a public deploy MUST set one of the two vars.
_PASSWORD_HASHES = [h.strip() for h in (os.environ.get('CNS_PASSWORD_HASH') or '').split(',') if h.strip()]
_PASSWORD_PLAIN = os.environ.get('CNS_APP_PASSWORD') or ''
_IMPORT_TOKEN = os.environ.get('CNS_IMPORT_TOKEN') or ''
# Bearer token for the headless catalog-sync trigger (POST /api/admin/sync-catalog);
# the settings-panel button uses the session instead. Loaded like _IMPORT_TOKEN.
_SYNC_TOKEN = os.environ.get('CNS_SYNC_TOKEN') or ''
AUTH_ENABLED = bool(_PASSWORD_HASHES or _PASSWORD_PLAIN)

# Carto basemap key (optional). The Voyager raster endpoint serves fine WITHOUT
# a key, so absent = unchanged behaviour; setting it attributes tile usage to
# our Carto account. It is NOT a secret — any visitor can read it out of the
# served page — so the real control is domain-restricting the key in the Carto
# dashboard. It lives in the environment purely to keep it out of this PUBLIC
# repo's git history (same place as the auth trio: /etc/cns.env on the VPS).
CARTO_KEY = os.environ.get('CNS_CARTO_KEY') or ''

_secret_key = os.environ.get('CNS_SECRET_KEY')
if not _secret_key:
    # Ephemeral key: the app still works, but sessions reset on every restart.
    _secret_key = secrets.token_hex(32)
app.secret_key = _secret_key

app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE='Lax',            # blocks cross-site POSTs carrying the cookie (CSRF defence)
    SESSION_COOKIE_SECURE=os.environ.get('CNS_INSECURE_COOKIES') != '1',
    PERMANENT_SESSION_LIFETIME=timedelta(days=14),
    # Reject oversized request bodies before they reach the JSON parser — a
    # cheap cap on a memory/CPU-amplification vector (huge /api/report.* payloads).
    MAX_CONTENT_LENGTH=int(os.environ.get('CNS_MAX_CONTENT_LENGTH', str(16 * 1024 * 1024))),
)

# Endpoints reachable WITHOUT a session. Everything else requires login when
# AUTH_ENABLED. 'static' serves the login page's CSS/JS; 'healthz' lets an
# uptime monitor probe the service without credentials.
# 'pics' is public so link scrapers (WhatsApp/LinkedIn) can fetch the og share
# card + icons after being bounced to /login — it serves only brand/catalog
# images, never user data.
_PUBLIC_ENDPOINTS = {'login', 'logout', 'healthz', 'static', 'pics', 'plane_images',
                     'embed', 'api_import', 'sync_catalog',
                     # The aircraft catalogue: public on purpose, its content is whitelisted in catalog_page.py.
                     'catalog',
                     # Quick Scan (static page on nrg2fly.com — can't log in).
                     # Both are per-IP rate-limited; see their route comments.
                     'public_airport_search', 'public_airport_photo'}

# In-memory per-IP hit counters — the login brute-force throttle and the public
# quick-scan endpoints share one table. Per-worker (not shared across gunicorn
# workers), which is fine for slowing guessing of a single shared password; a
# determined attacker is further bounded by the password's own entropy. For
# multi-instance deployments move this to Redis.
_LOGIN_MAX_ATTEMPTS = 8
_LOGIN_WINDOW_S = 300
_RL_LOCK = threading.Lock()
_rl = {}                                      # (bucket, ip) -> (count, window_start)


def _hits(bucket, ip, window_s, inc=1):
    """Hits from `ip` in `bucket` inside the current window, after adding `inc`."""
    now = time.time()
    with _RL_LOCK:
        count, start = _rl.get((bucket, ip), (0, now))
        if now - start > window_s:
            count, start = 0, now
        count += inc
        _rl[(bucket, ip)] = (count, start)
        return count


def _password_ok(candidate):
    """Constant-time check of a submitted password against the configured one."""
    candidate = candidate or ''
    if _PASSWORD_HASHES:
        ok = False
        for h in _PASSWORD_HASHES:   # check every hash: no early exit, no timing hint at which matched
            try:
                ok = check_password_hash(h, candidate) or ok
            except Exception:
                pass
        return ok
    if _PASSWORD_PLAIN:
        return hmac.compare_digest(candidate, _PASSWORD_PLAIN)
    return False


def _safe_next(target):
    """Only allow same-site relative redirects after login (no open redirect)."""
    if target and target.startswith('/') and not target.startswith('//'):
        return target
    return url_for('index')


def _compute_asset_version():
    """Cache-busting token for /static/*.js, computed ONCE at startup so it adds
    nothing to request latency. It's the current git commit, so the token only
    changes when new code is DEPLOYED — between deploys the static URLs are
    identical and browsers cache the JS exactly as before (zero per-load cost).
    On a deploy the token changes, forcing a single fresh fetch — which is the
    point: it kills the stale-cache bug. Falls back to the process start time if
    git isn't available (still stable per process / per restart)."""
    try:
        sha = subprocess.check_output(
            ['git', 'rev-parse', '--short', 'HEAD'],
            cwd=os.path.dirname(os.path.abspath(__file__)),
            stderr=subprocess.DEVNULL,
        ).decode().strip()
        if sha:
            return sha
    except Exception:
        pass
    return str(int(time.time()))


ASSET_VERSION = _compute_asset_version()


@app.context_processor
def _inject_carto_key():
    """Expose the Carto key to EVERY template (read per request, so tests and a
    restart-free env change both take effect) as the ready-to-append query
    string — empty when unset, which is the keyless endpoint we shipped with."""
    return {'carto_key_qs': ('?key=' + CARTO_KEY) if CARTO_KEY else ''}


# MDN-recommended UA test: presence of "Mobi" covers iPhone Safari, Chrome/
# Firefox on Android, etc., without false-positiving Android tablets. Users
# misidentified either way can override with /?desktop=1 or /?mobile=1 (sticky).
_MOBILE_UA_RE = re.compile(r'Mobi', re.I)

# ---- server-side persistence for user-defined planes & chargers ----------
# Lives in ./data so it's separate from the built-in JSON in the repo. .gitignore
# keeps the data dir out of version control, so deploys never overwrite user data.
DATA_DIR = os.path.join(os.path.dirname(__file__), 'data')
CUSTOM_CHARGERS_FILE = os.path.join(DATA_DIR, 'custom_chargers.json')
MAX_CUSTOMS = 5    # keeps the UI tidy and the data file bounded
CHARGERS_LOG = os.path.join(DATA_DIR, 'chargers_log.txt')
AUTH_LOG = os.path.join(DATA_DIR, 'auth_log.txt')


def _client_ip():
    """Real client IP — ProxyFix (CNS_BEHIND_PROXY, top of file) puts it there."""
    return request.remote_addr or '?'


def _log(kind, action, **fields):
    """Append a one-line audit record. Never raises — logging must never break
    the API path. Lines are short (well under PIPE_BUF) so concurrent writers
    on POSIX don't interleave."""
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        ts = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        fields.setdefault('from', _client_ip())
        body = ' '.join(
            k + '=' + (json.dumps(v, ensure_ascii=False) if isinstance(v, str) else str(v))
            for k, v in fields.items())
        line = f'{ts} {action:<7} {body}\n'
        with open({'chargers': CHARGERS_LOG, 'auth': AUTH_LOG}[kind], 'a', encoding='utf-8') as f:
            f.write(line)
    except OSError:
        pass


def _is_finite_num(x):
    """True iff x is a real, finite number (rejects None, str, inf, NaN)."""
    try:
        return math.isfinite(float(x))
    except (TypeError, ValueError):
        return False


def _read_list(path):
    if not os.path.exists(path):
        return []
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
            if not isinstance(data, list):
                return []
            # Drop entries that violate numeric invariants (inf/NaN from older
            # versions that didn't bound-check). Keeping them risks 500s deep
            # in the simulator math. We silently filter — operators can spot
            # gaps via the audit log.
            cleaned = []
            for entry in data:
                if not isinstance(entry, dict):
                    continue
                if _is_finite_num(entry.get('power_kw')):
                    cleaned.append(entry)
            return cleaned
    except (OSError, ValueError):
        return []


def _write_list(path, data):
    # Write-to-temp + atomic rename: a concurrent reader never sees a torn,
    # half-written JSON file, and a crash mid-write leaves the old file intact.
    notion_sync.atomic_write_json(path, data)


@contextlib.contextmanager
def _custom_lock():
    """Cross-process mutex around the read-modify-write of the customs file.
    Without it, two gunicorn workers handling concurrent POSTs can both read
    the same list, each append, and the second write silently drops the first
    entry (and the MAX_CUSTOMS cap can be raced past). No-op where fcntl is
    unavailable (Windows dev), matching the previous best-effort behaviour."""
    if fcntl is None:
        yield
        return
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(os.path.join(DATA_DIR, '.chargers.lock'), 'w') as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lf, fcntl.LOCK_UN)


def _new_id(prefix):
    return f"{prefix}_{int(time.time() * 1000)}"


# A client may supply its own id (the localStorage→server migration in
# static/planes.js re-posts legacy entries with their existing ids). Accept it
# only when it's a sane token AND not already taken — otherwise DELETE-by-id
# could remove a different entry than the one the user clicked.
_CLIENT_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


def _accept_client_id(client_id, data):
    cid = str(client_id or '')
    if _CLIENT_ID_RE.match(cid) and not any(e.get('id') == cid for e in data):
        return cid
    return None


@app.before_request
def _require_login():
    """Gate every endpoint behind the shared password when auth is enabled.
    Public endpoints (login/logout/health/static) and an already-authenticated
    session pass through. API calls get a JSON 401; page loads get redirected
    to the login screen (preserving where they were headed)."""
    if not AUTH_ENABLED:
        return None
    if request.endpoint in _PUBLIC_ENDPOINTS:
        return None
    if session.get('authed'):
        return None
    if request.path.startswith('/api/'):
        return jsonify({'error': 'Authentication required. Please log in.'}), 401
    return redirect(url_for('login', next=request.path))


@app.after_request
def _security_headers(resp):
    """Defence-in-depth response headers applied to every response."""
    is_embed = request.path == '/embed'

    resp.headers.setdefault('X-Content-Type-Options', 'nosniff')
    if not is_embed:
        resp.headers.setdefault('X-Frame-Options', 'SAMEORIGIN')
    resp.headers.setdefault('Referrer-Policy', 'strict-origin-when-cross-origin')
    resp.headers.setdefault('Permissions-Policy', 'geolocation=(), microphone=(), camera=()')

    if os.environ.get('CNS_DISABLE_CSP') != '1':
        if is_embed:
            resp.headers.setdefault('Content-Security-Policy', (
                "default-src 'none'; "
                "script-src 'unsafe-inline' https://unpkg.com; "
                "style-src 'unsafe-inline' https://unpkg.com; "
                "img-src data: https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://unpkg.com; "
                "connect-src https://*.basemaps.cartocdn.com https://server.arcgisonline.com; "
                "frame-ancestors *"
            ))
        else:
            # CSP scoped to the origins the app actually uses (Bootstrap/driver.js on
            # jsDelivr, Leaflet on unpkg, Google Fonts, Carto map tiles, Esri satellite).
            # 'unsafe-inline' is required by the app's inline scripts/styles; tightening
            # that to nonces is a follow-up (see docs/SECURITY_REVIEW.md).
            resp.headers.setdefault('Content-Security-Policy', (
                "default-src 'self'; "
                "base-uri 'self'; "
                "object-src 'none'; "
                "frame-ancestors 'self'; "
                "form-action 'self'; "
                "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; "
                "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://fonts.googleapis.com; "
                "font-src 'self' data: https://fonts.gstatic.com; "
                "img-src 'self' data: blob: https://*.basemaps.cartocdn.com https://server.arcgisonline.com "
                "https://unpkg.com https://cdn.jsdelivr.net https://cns.ghettofaust.exposed; "
                "connect-src 'self' https://*.basemaps.cartocdn.com https://server.arcgisonline.com; "
                # the v2 map (MapLibre GL) decodes tiles in a web worker it starts from a blob URL
                "worker-src 'self' blob:; child-src 'self' blob:"
            ))
    return resp


@app.route('/healthz')
def healthz():
    """Unauthenticated liveness probe for uptime monitoring."""
    return jsonify({'status': 'ok'})


@app.route('/login', methods=['GET', 'POST'])
def login():
    if not AUTH_ENABLED:
        return redirect(url_for('index'))
    if session.get('authed'):
        return redirect(_safe_next(request.args.get('next')))

    error = None
    if request.method == 'POST':
        ip = _client_ip()
        if _hits('login', ip, _LOGIN_WINDOW_S, inc=0) >= _LOGIN_MAX_ATTEMPTS:
            _log('auth', 'BLOCK', reason='rate-limited')
            return render_template('login.html',
                                   error='Too many attempts. Wait a few minutes and try again.'), 429
        if _password_ok(request.form.get('password', '')):
            session.clear()
            session['authed'] = True
            session.permanent = True
            with _RL_LOCK:
                _rl.pop(('login', ip), None)
            _log('auth', 'LOGIN')
            return redirect(_safe_next(request.form.get('next') or request.args.get('next')))
        _hits('login', ip, _LOGIN_WINDOW_S)
        _log('auth', 'FAIL')
        error = 'Incorrect password.'

    return render_template('login.html', error=error,
                           next=request.args.get('next', '')), (401 if error else 200)


@app.route('/logout')
def logout():
    session.clear()
    return redirect(url_for('login') if AUTH_ENABLED else url_for('index'))


@app.route('/')
def index():
    override = request.args.get('desktop') == '1' or request.cookies.get('cns_force_desktop') == '1'
    clear    = request.args.get('mobile') == '1'
    if clear:
        override = False
    if not override and _MOBILE_UA_RE.search(request.headers.get('User-Agent', '')):
        return redirect('/m/')
    resp = make_response(render_template('desktop.html', planes=simulator.planes, chargers=simulator.chargers, asset_version=ASSET_VERSION))
    if request.args.get('desktop') == '1':
        resp.set_cookie('cns_force_desktop', '1', max_age=60*60*24*365, samesite='Lax')
    elif clear:
        resp.set_cookie('cns_force_desktop', '', max_age=0, samesite='Lax')
    return resp


# The new shell was reviewed at /v2 before it took over `/`; its bookmarks and
# share links keep working. The browser carries the #hash across the redirect.
@app.route('/v2')
def index_v2():
    qs = request.query_string.decode()
    return redirect(url_for('index') + ('?' + qs if qs else ''))


@app.route('/v2/s/<slug>')
def share_open_v2(slug):
    return redirect(url_for('share_open', slug=slug))


@app.route('/s/<slug>')
def share_open(slug):
    """Open a shared route or build: serve the planner with the saved state
    injected so the front-end restores it (the address bar stays /s/<slug>).
    Unknown slug → the planner boots normally (no injection).
    Desktop template only; mobile share handling is a follow-up."""
    state = shares.load_state(slug)
    return make_response(render_template(
        'desktop.html', planes=simulator.planes, chargers=simulator.chargers,
        asset_version=ASSET_VERSION, share_state=state,
    ))


# The classic shell, for the tests/ui harness only (its parity checks drive it
# as the reference). Off unless CNS_CLASSIC=1; goes when those checks go.
if os.environ.get('CNS_CLASSIC') == '1':
    @app.route('/classic')
    @app.route('/classic/s/<slug>')
    def index_classic(slug=None):
        return render_template('index.html', planes=simulator.planes, chargers=simulator.chargers,
                               asset_version=ASSET_VERSION, share_state=shares.load_state(slug) if slug else None)


# The embed's timeline mode: the electric-aviation vision as year stops.
# Pure config, deliberately NOT tied to the Notion-synced plane catalog: ids
# there are regenerated by the sync (v1 matched on them and live silently
# dropped the stops whose ids had changed). These are the fixed VISION numbers
# told on nrg2fly.com; edit them here.
EMBED_TIMELINE = [
    {'year': '2024', 'name': 'Velis Electro',        'seats': 2,  'range_km': 100},
    {'year': '2027', 'name': 'Beta Alia CX300',      'seats': 6,  'range_km': 350},
    {'year': '2030', 'name': 'Vaeridion Microliner', 'seats': 9,  'range_km': 500},
    {'year': '2035', 'name': 'Elysian E9X',          'seats': 90, 'range_km': 750},
]


@app.route('/embed')
def embed():
    """Public embed page — serves a lightweight, iframe-embeddable preview card."""
    origin_q    = request.args.get('origin', '').strip()
    dest_q      = request.args.get('destination', '').strip()
    plane_id    = request.args.get('plane', '').strip()
    charger_id  = request.args.get('charger', '').strip()
    trip_type   = request.args.get('tripType', 'one-way')
    theme       = request.args.get('theme', 'light')
    utm_source  = request.args.get('utm_source', '')
    timeline_on = request.args.get('timeline', '') == '1'

    airports = simulator.get_all_airports()

    origin = resolve_airport(origin_q, airports) if origin_q else None
    destination = resolve_airport(dest_q, airports) if dest_q else None

    # Resolve plane (fallback: first catalog plane)
    plane = None
    for p in simulator.planes:
        if p['id'] == plane_id:
            plane = p
            break
    if not plane:
        # Prefer beta_plane (mid-size, showcase aircraft) as embed default
        for p in simulator.planes:
            if p['id'] == 'beta_plane':
                plane = p
                break
        if not plane:
            plane = simulator.planes[0]

    # Resolve charger (fallback: plane's default, then first catalog charger)
    charger = None
    for ch in simulator.chargers:
        if ch['id'] == (charger_id or plane.get('default_charger_id', '')):
            charger = ch
            break
    if not charger:
        charger = simulator.chargers[0]

    # Determine tier and optionally simulate
    sim_result = None
    if origin and destination:
        tier = 'full' if plane_id else 'route'
        try:
            sim_result = simulator.simulate(
                plane['id'], origin['ident'], destination['ident'],
                charger['id'], trip_type)
        except Exception:
            sim_result = None
    elif origin:
        tier = 'range'
    else:
        tier = 'network'

    # Build share state for click-through URL
    share_state = {'v': 1}
    if origin:
        share_state['o'] = origin['ident']
    if destination:
        share_state['d'] = destination['ident']
    share_state['a'] = plane['id']
    share_state['c'] = charger['id']
    share_state['t'] = trip_type
    share_state['f'] = {'n': 1, 'u': 'day'}
    share_state['w'] = True
    share_state['s'] = []

    cns_base = request.host_url.rstrip('/')
    if origin or destination:
        click_url = cns_base + '/#r=' + encode_share_state(share_state)
    else:
        click_url = cns_base + '/'

    # Timeline mode (range tier only): fixed vision stops, see EMBED_TIMELINE.
    timeline = list(EMBED_TIMELINE) if (timeline_on and tier == 'range') else None

    # Reachable airports for range tier
    reachable = []
    if tier == 'range':
        olat, olon = origin['latitude_deg'], origin['longitude_deg']
        # Timeline mode builds ONE payload for every era: computed at the largest
        # vision range, each entry carrying its distance so the client slider
        # filters instantly. Pool: medium+large across the whole span, plus the
        # small airfields inside the smallest (trainer-era) range — those are the
        # whole point of the 2024 view, but including every small strip out to
        # 750 km would triple the payload and the marker count for dots nobody
        # can tell apart at that zoom.
        tl_ranges = [s['range_km'] for s in timeline or ()]
        limit = max(tl_ranges) if timeline else plane.get('range_km', 500)
        min_rng = min(tl_ranges, default=0)
        for ap in airports:
            if ap['ident'] == origin['ident']:
                continue
            d = haversine(olat, olon, ap['latitude_deg'], ap['longitude_deg'])
            if d <= limit and (not timeline
                               or ap.get('type') in ('large_airport', 'medium_airport')
                               or d <= min_rng):
                reachable.append({
                    'ident': ap['ident'], 'name': ap['name'],
                    'lat': ap['latitude_deg'], 'lon': ap['longitude_deg'],
                    'type': ap['type'], 'dist': round(d, 1),
                })

    # Airports for network tier (medium+ only to keep the map fast)
    network_airports = []
    if tier == 'network':
        network_airports = [
            {'ident': ap['ident'], 'name': ap['name'],
             'lat': ap['latitude_deg'], 'lon': ap['longitude_deg']}
            for ap in airports
            if ap.get('type') in ('large_airport', 'medium_airport')
        ]

    resp = make_response(render_template(
        'embed.html',
        tier=tier, theme=theme,
        origin=origin, destination=destination,
        plane=plane, charger=charger,
        sim_result=sim_result,
        reachable=reachable,
        network_airports=network_airports,
        timeline=timeline,
        click_url=click_url,
        utm_source=utm_source,
    ))
    resp.headers['Cache-Control'] = 'public, max-age=3600'
    resp.headers['Vary'] = 'Accept-Encoding'
    return resp


@app.route('/m/')
def index_mobile():
    """Mobile-first variant: full-screen map + Google-Maps-style bottom
    sheet + slim top bar. Reuses every static/*.js module from the
    desktop build — only the layout + bottom-sheet glue (static/mobile.js)
    is mobile-specific. Desktop template is unchanged."""
    return render_template('index_mobile.html', planes=simulator.planes, chargers=simulator.chargers)


# ---- the public aircraft catalogue ---------------------------------------------
# No login, no session, no cookies. catalog_page.py decides what may be shown; the finished page is kept until the
# catalog file changes, so an anonymous visitor costs a dict lookup.
def _catalog():
    return catalog_page.current(simulator.planes, simulator.base_dir, DATA_DIR)


@app.route('/catalog', strict_slashes=False)
def catalog():
    cat = _catalog()
    aircraft = request.args.get('aircraft', '')
    aircraft = aircraft if aircraft in cat['photos'] else ''      # known ids only: they bound the page cache
    page = cat['pages'].get(aircraft)
    if page is None:
        import gzip
        html = render_template('catalog.html', asset_version=ASSET_VERSION, site=catalog_page.SITE, stages=catalog_page.STAGES,
                               shown=next((a for a in cat['data']['fleet'] if a['key'] == aircraft), None), **cat['data']).encode()
        page = cat['pages'][aircraft] = (html, gzip.compress(html, 6), catalog_page.version(html))
    html, gz, etag = page
    zipped = _accepts_gzip()
    resp = app.response_class(gz if zipped else html, mimetype='text/html')
    if zipped:
        resp.headers['Content-Encoding'] = 'gzip'
    resp.set_etag(etag + ('-gz' if zipped else ''))
    resp.headers['Vary'] = 'Accept-Encoding'
    resp.headers['Cache-Control'] = 'private, max-age=300'      # private: a signed-in visitor's response renews their session
    return resp.make_conditional(request)


@app.route('/pics/<path:filename>')
def pics(filename):
    return send_from_directory('pics', filename)


@app.route('/plane-images/<path:filename>')
@app.route('/plane-images/card/<aircraft>-<int:width>.<any(webp,jpg):ext>')
def plane_images(filename=None, aircraft=None, width=None, ext=None):
    if aircraft:      # the catalogue's small versions, asked for by aircraft and made once per size
        src = _catalog()['photos'].get(aircraft)
        if (ext, width) not in catalog_page.PHOTO_SIZES or not src or not os.path.isfile(src):
            abort(404)
        small = catalog_page.small_photo(src, os.path.join(DATA_DIR, 'plane_images_small'), aircraft, width, ext)
        out = small or src
        resp = send_file(out, download_name=aircraft + os.path.splitext(out)[1])   # not the file's own name
        resp.headers['Cache-Control'] = 'private, max-age=2592000'      # 30 days; private: see catalog() above
        return resp
    # Aircraft photos uploaded in Notion, downloaded by notion_sync.py into
    # data/plane_images/ (Notion's own file urls are short-lived signed links).
    # Public for the same reason as /pics: catalog imagery only, never user data;
    # send_from_directory refuses path traversal.
    return send_from_directory(os.path.join(DATA_DIR, 'plane_images'), filename)


@app.route('/api/airports', methods=['GET'])
def get_airports():
    return jsonify(simulator.get_all_airports())


# ---- world airports (v2) -----------------------------------------------------
# The compact columnar feed prepare_world.py writes (~48,000 airports, ~5.6 MB, ~1.4 MB gzipped).
# Read and gzipped once; the content hash is its ETag and rides in the page's URL for it, so the
# browser keeps it until a rebuild changes the hash.
WORLD_FEED = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static', 'geo', 'airports-world.json')
_world_cache = {}


def world_feed_hash():
    """The world feed's content hash (from its first bytes; cheap enough for every page), or '' when not built."""
    try:
        mtime = os.path.getmtime(WORLD_FEED)
    except OSError:
        return ''
    if _world_cache.get('hmtime') != mtime:
        with open(WORLD_FEED, 'rb') as f:
            head = f.read(200)
        m = re.search(rb'"hash":"([0-9a-f]+)"', head)
        _world_cache.update(hmtime=mtime, hash=m.group(1).decode() if m else str(int(mtime)))
    return _world_cache['hash']


def world_feed():
    """(hash, raw bytes, gzipped bytes) of the world feed, or None when it hasn't been built. Read and gzipped once
    per worker, on the first request for the feed itself."""
    h = world_feed_hash()
    if not h:
        return None
    if _world_cache.get('fhash') != h:
        import gzip
        with open(WORLD_FEED, 'rb') as f:
            raw = f.read()
        _world_cache.update(fhash=h, raw=raw, gz=gzip.compress(raw, 6))
    return h, _world_cache['raw'], _world_cache['gz']


@app.context_processor
def _inject_world_hash():
    return {'world_airports_hash': world_feed_hash()}


def _accepts_gzip():
    for part in (request.headers.get('Accept-Encoding') or '').split(','):
        name, _, params = part.strip().partition(';')
        if name.strip().lower() in ('gzip', '*'):
            q = re.search(r'q=([0-9.]+)', params)
            return not q or float(q.group(1)) > 0
    return False


@app.route('/api/airports/world', methods=['GET'])
def get_world_airports():
    w = world_feed()
    if not w:
        return jsonify({'error': 'The world airport set has not been built (prepare_world.py).'}), 404
    h, raw, gz = w
    etag = '"' + h + '"'
    if request.headers.get('If-None-Match') == etag:
        resp = app.response_class(status=304)
    elif _accepts_gzip():
        resp = app.response_class(gz, mimetype='application/json')
        resp.headers['Content-Encoding'] = 'gzip'
    else:
        resp = app.response_class(raw, mimetype='application/json')
    resp.headers['ETag'] = etag
    resp.headers['Vary'] = 'Accept-Encoding'
    resp.headers['Cache-Control'] = 'private, max-age=31536000, immutable'   # behind the login, like /api/airports
    return resp


# ---- airport hover photo (live-map preview) ---------------------------------
# A small WebP thumbnail per airport for the map's hover popup. Reuses the PDF
# cover's exact resolution pipeline (report.airport_photo_thumb -> curated photo /
# Wikidata-Wikipedia lead image / Esri satellite fallback) and its on-disk cache,
# so the hover image is literally "just like in the PDF". Auth-gated like the rest
# of the app (only logged-in users hovering the map reach it), which also bounds
# the outbound Wikimedia/Esri fetches to authenticated callers.
_airport_idx = {}


def _airport_by_ident(ident, world=True):
    """The airport record for a photo: any airport the v2 map shows (world), or only the European set (the
    anonymous public endpoint, which keeps its outbound Wikimedia/Esri fetches to the ~7,800 it always had)."""
    ident = (ident or '').strip().upper()
    if not report._SAFE_IDENT_RE.match(ident):
        return None
    if world not in _airport_idx:
        _airport_idx[world] = {a['ident'].upper(): a
                               for a in simulator.get_all_airports(world=world) if a.get('ident')}
    return _airport_idx[world].get(ident)


# ── Airport resolution (used by /embed) ────────────────────────────────────
_TYPE_RANK = {'large_airport': 0, 'medium_airport': 1, 'small_airport': 2}

def resolve_airport(query, airports):
    """Resolve a fuzzy airport name or ICAO/IATA code to an airport record.

    Matching priority: exact ICAO → exact IATA → exact municipality →
    substring on name (prefer larger type) → substring on municipality
    (prefer larger type).  Returns None if no match.
    """
    q = (query or '').strip()
    if not q:
        return None
    q_upper = q.upper()
    q_lower = q.lower()

    for ap in airports:
        if ap['ident'].upper() == q_upper:
            return ap

    for ap in airports:
        if (ap.get('iata_code') or '').upper() == q_upper:
            return ap

    for ap in airports:
        if (ap.get('municipality') or '').lower() == q_lower:
            return ap

    hits = [ap for ap in airports if q_lower in ap['name'].lower()]
    if hits:
        return min(hits, key=lambda a: _TYPE_RANK.get(a.get('type'), 9))

    hits = [ap for ap in airports if q_lower in (ap.get('municipality') or '').lower()]
    if hits:
        return min(hits, key=lambda a: _TYPE_RANK.get(a.get('type'), 9))

    return None


def encode_share_state(state):
    """Encode a CNSShare-compatible state dict to a base64url string.

    Matches the encoding in static/share.js: JSON → UTF-8 → base64url (no padding).
    """
    json_bytes = json.dumps(state, separators=(',', ':')).encode()
    return base64.urlsafe_b64encode(json_bytes).rstrip(b'=').decode()


def _photo_response(ap, box=360):
    """The airport-photo response shared by the authed and the public route."""
    data, credit = report.airport_photo_thumb(
        ap['ident'], ap.get('name', ''),
        ap.get('latitude_deg'), ap.get('longitude_deg'), ap.get('type'),
        box=box, iso_country=ap.get('iso_country', ''))
    if not data:
        if credit == '__busy__':
            # cold-build slots full — ask the client to retry (it must NOT cache
            # this as "no photo"), rather than queueing behind a held worker.
            return Response(status=503, headers={'Retry-After': '2'})
        abort(404)   # no usable image — the client falls back to the plain popup
    resp = Response(data, mimetype='image/webp')
    # Fetched once, then served from the on-disk thumbnail cache; let the browser
    # hold it too so a re-hover never re-requests.
    resp.headers['Cache-Control'] = 'public, max-age=604800'
    if credit:
        resp.headers['X-Photo-Credit'] = quote(credit)   # may carry non-ASCII (—, ©)
    return resp


@app.route('/api/airport-photo/<ident>', methods=['GET'])
def airport_photo(ident):
    ap = _airport_by_ident(ident)
    if ap is None:
        abort(404)
    return _photo_response(ap)


# ---- public quickscan endpoints ----------------------------------------------
# The Quick Scan on nrg2fly.com is a static page: it cannot log in, so it gets
# two deliberately narrow public endpoints instead of a session. Both are
# per-IP rate-limited (the reason the authed photo route is gated is to bound
# outbound Wikimedia/Esri fetches — the limiter plus the on-disk photo cache
# keeps that bound for anonymous callers too) and answer with CORS only for
# the nrg2fly.com origins that actually host the scan.

_QS_ALLOWED_ORIGINS = ('https://nrg2fly.com', 'https://www.nrg2fly.com')


def _qs_cors(resp):
    origin = request.headers.get('Origin', '')
    if origin in _QS_ALLOWED_ORIGINS:
        resp.headers['Access-Control-Allow-Origin'] = origin
        resp.headers['Vary'] = 'Origin'
    return resp


_qs_search_rows = None                        # built once, on the first search


def _qs_search_index():
    """Compact lowercase search rows over the already-loaded airports list.
    Built lazily once per worker; ~8k small dicts."""
    global _qs_search_rows
    if _qs_search_rows is None:
        rows = []
        for a in simulator.get_all_airports():
            if not a.get('ident') or a.get('latitude_deg') in (None, ''):
                continue
            rows.append({
                'ident': a['ident'],
                'name': a.get('name') or '',
                'muni': a.get('municipality') or '',
                'type': a.get('type') or '',
                'lat': a.get('latitude_deg'),
                'lon': a.get('longitude_deg'),
                '_name': (a.get('name') or '').lower(),
                '_muni': (a.get('municipality') or '').lower(),
                '_ident': (a.get('ident') or '').lower(),
                '_iata': (a.get('iata_code') or '').lower(),
            })
        _qs_search_rows = rows
    return _qs_search_rows


@app.route('/api/public/airport-search', methods=['GET'])
def public_airport_search():
    q = (request.args.get('q') or '').strip().lower()
    if len(q) < 2:
        return _qs_cors(jsonify([]))
    if _hits('search', _client_ip(), 60) > 120:        # type-ahead fires per keystroke
        resp = jsonify({'error': 'rate limited'})
        resp.status_code = 429
        return _qs_cors(resp)

    scored = []
    for r in _qs_search_index():
        if q == r['_ident'] or q == r['_iata']:
            rank = 0
        elif r['_name'].startswith(q):
            rank = 1
        elif any(w.startswith(q) for w in r['_name'].split()):
            rank = 2
        elif q in r['_name'] or q in r['_muni']:
            rank = 3
        else:
            continue
        scored.append((rank, _TYPE_RANK.get(r['type'], 3), r['_name'], r))
    scored.sort(key=lambda t: t[:3])

    out = [{'ident': r['ident'], 'name': r['name'], 'municipality': r['muni'],
            'type': r['type'], 'lat': r['lat'], 'lon': r['lon']}
           for _, _, _, r in scored[:8]]
    resp = _qs_cors(jsonify(out))
    resp.headers['Cache-Control'] = 'public, max-age=3600'   # keyed per q, safe to share
    return resp


@app.route('/api/public/airport-photo/<ident>', methods=['GET'])
def public_airport_photo(ident):
    # Photo cold-builds do real work (Wikidata/Esri fetch + render): tighter cap.
    if _hits('photo', _client_ip(), 60) > 15:
        return _qs_cors(Response(status=429))
    ap = _airport_by_ident(ident, world=False)
    if ap is None:
        abort(404)
    # Fixed hero size — no client-controlled dimensions, so the cache can't be
    # ballooned by size-probing and every viewer shares one cached image.
    return _qs_cors(_photo_response(ap, box=1100))


# ---- airport-resident chargers (real-world NRG2FLY install data) -------------
# Structured per-airport plug data, keyed by ICAO. Loaded once at startup (it's
# a small tracked catalog, like planes.json / chargers.json), so reads add no
# per-request file IO. Missing/invalid file degrades to an empty mapping rather
# than crashing the app.
def _load_airport_chargers():
    path = os.path.join(os.path.dirname(__file__), 'airports', 'airport_chargers.json')
    try:
        with open(path) as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


AIRPORT_CHARGERS = _load_airport_chargers()


@app.route('/api/airport-chargers', methods=['GET'])
def get_airport_chargers():
    return jsonify(AIRPORT_CHARGERS)


@app.route('/api/airport-chargers/<icao>', methods=['GET'])
def get_airport_chargers_one(icao):
    airport = AIRPORT_CHARGERS.get(icao.upper())
    if airport is None:
        return jsonify({"error": "not found"}), 404
    return jsonify(airport)


# Live status of those chargers, where a site has a source for it (charger_status.py). Behind the login
# like the rest; a provider that is down gives stale or unknown statuses here, never an error.
LIVE_CHARGERS = charger_status.LiveStatus(AIRPORT_CHARGERS)


@app.route('/api/charger-status', methods=['GET'])
def get_charger_status():
    resp = jsonify(LIVE_CHARGERS.answer())
    resp.headers['Cache-Control'] = 'no-store'
    return resp


# ---- live weather --------------------------------------------------------------
# The forecast wind field (weather.py) and the airports' reports (airport_weather.py): NOAA, fetched for everybody together and kept
# in data/weather/. Nothing is fetched, and no thread runs, until somebody asks.
WEATHER_DIR = os.environ.get('CNS_WEATHER_DIR') or os.path.join(DATA_DIR, 'weather')


def _airport_place(ident):
    ap = _airport_by_ident(ident)
    return (ap['latitude_deg'], ap['longitude_deg']) if ap and '' not in (ap['latitude_deg'], ap['longitude_deg']) else None


FORECAST = weather.Forecast(WEATHER_DIR)
AIRPORT_CONDITIONS = airport_weather.AirportConditions(WEATHER_DIR, _airport_place)


def _weather_answer(source, ask):
    """`ask(hour)` -> the answer as compact JSON, gzipped when the browser takes it; 400 for a question that cannot be answered,
    503 with Retry-After when there is no weather to be had right now."""
    asked = request.args.get('t', 'now')
    try:
        body = json.dumps(ask(weather.parse_hour(asked, source.clock())), separators=(',', ':')).encode()
    except weather.BadRequest as e:
        return jsonify({'error': str(e)}), 400
    except (weather.Unavailable, OSError) as e:
        if isinstance(e, OSError):      # a full disk, say: the folder is where both workers meet
            app.logger.exception('weather folder')
            e = weather.Unavailable('The weather cannot be had right now. Try again in a few minutes.', 60)
        resp = jsonify({'error': str(e)})
        resp.status_code, resp.headers['Retry-After'], resp.headers['Cache-Control'] = 503, str(e.retry), 'no-store'
        return resp
    etag = hashlib.sha1(body).hexdigest()[:16]
    zipped = _accepts_gzip()
    resp = app.response_class(gzip.compress(body, 5) if zipped else body, mimetype='application/json')
    if zipped:
        resp.headers['Content-Encoding'] = 'gzip'
    resp.set_etag(etag + ('-gz' if zipped else ''))
    resp.headers['Vary'] = 'Accept-Encoding'
    resp.headers['Cache-Control'] = 'private, max-age=' + ('60' if asked == 'now' else '300')     # a newer run or report may come in
    return resp.make_conditional(request)


@app.route('/api/weather/field', methods=['GET'])
def get_weather_field():
    return _weather_answer(FORECAST, lambda hour: FORECAST.field(weather.parse_box(request.args.get('box')), hour))


@app.route('/api/weather/airports', methods=['GET'])
def get_weather_airports():
    return _weather_answer(AIRPORT_CONDITIONS, lambda hour: AIRPORT_CONDITIONS.answer(airport_weather.parse_ids(request.args.get('ids')), hour))


# ---- custom chargers (shared across all visitors on this server) ----
# Custom planes were retired at the Notion-catalog cutover (Phase 3): the fleet
# is managed in Notion, so there is no user-facing way to add aircraft anymore.
@app.route('/api/custom/chargers', methods=['GET'])
def list_custom_chargers():
    return jsonify(_read_list(CUSTOM_CHARGERS_FILE))


@app.route('/api/custom/chargers', methods=['POST'])
def add_custom_charger():
    c = request.json or {}
    try:
        power = float(c.get('power_kw'))
    except (TypeError, ValueError):
        _log('chargers', 'REJECT', reason='non-numeric power_kw', name=c.get('name', ''))
        return jsonify({'error': 'power_kw must be a number'}), 400
    if not c.get('name') or not (power > 0):
        _log('chargers', 'REJECT', reason='missing or non-positive fields', name=c.get('name', ''))
        return jsonify({'error': 'name + positive power_kw required'}), 400
    if not math.isfinite(power):
        _log('chargers', 'REJECT', reason='non-finite power_kw', name=c.get('name', ''))
        return jsonify({'error': 'power_kw must be a finite number'}), 400
    if not (power <= 100_000):
        _log('chargers', 'REJECT', reason='value out of range', name=c.get('name', ''))
        return jsonify({'error': 'power_kw ≤ 100000'}), 400

    with _custom_lock():
        data = _read_list(CUSTOM_CHARGERS_FILE)
        if len(data) >= MAX_CUSTOMS:
            _log('chargers', 'REJECT', reason=f'cap of {MAX_CUSTOMS} reached', name=c.get('name', ''))
            return jsonify({'error': f'Limit of {MAX_CUSTOMS} custom chargers reached — remove one first.'}), 400

        saved = {'id': _accept_client_id(c.get('id'), data) or _new_id('charger'),
                 'name': str(c['name'])[:80],
                 'power_kw': power}

        data.append(saved)
        _write_list(CUSTOM_CHARGERS_FILE, data)
    _log('chargers', 'ADD', **saved)
    return jsonify(saved), 201


@app.route('/api/custom/chargers/<charger_id>', methods=['DELETE'])
def delete_custom_charger(charger_id):
    with _custom_lock():
        data = _read_list(CUSTOM_CHARGERS_FILE)
        target = next((c for c in data if c.get('id') == charger_id), None)
        if not target:
            _log('chargers', 'MISS', op='delete', id=charger_id)
            return jsonify({'error': 'not found'}), 404
        kept = [c for c in data if c.get('id') != charger_id]
        _write_list(CUSTOM_CHARGERS_FILE, kept)
    _log('chargers', 'DELETE', id=charger_id, name=target.get('name', ''))
    return jsonify({'deleted': charger_id})


@app.route('/api/simulate', methods=['POST'])
def simulate_flight():
    data = request.json
    origin = data.get('origin')
    destination = data.get('destination')
    plane_id = data.get('plane_id')
    charger_id = data.get('charger_id')
    trip_type = data.get('trip_type', 'one-way')
    plane_obj = data.get('plane')        # optional user-defined custom aircraft
    charger_obj = data.get('charger')    # optional user-defined custom charger
    stops = data.get('stops') or None    # optional charging-stop waypoints (list of {name,lat,lon[,ident,type]})

    if not all([origin, destination]) or not (plane_id or plane_obj) or not (charger_id or charger_obj):
        return jsonify({"error": "Missing parameters"}), 400

    # Origin == destination on a STOP-LESS one-way / retour is a degenerate
    # zero-distance flight (success:true with all-zero numbers) — reject early.
    # A multi-stop trip that returns to base is a legitimate rotation
    # (e.g. AMS->LHR->AMS->...->AMS) — with stops the legs have real distance, so
    # this is NOT degenerate. The relaxation deliberately covers ALL non-training
    # types (oneway/retour/circular): skip the check whenever stops are present.
    if trip_type != 'training' and not stops:
        same = False
        if isinstance(origin, dict) and isinstance(destination, dict):
            same = (origin.get('lat') == destination.get('lat')
                    and origin.get('lon') == destination.get('lon'))
        elif isinstance(origin, str) and isinstance(destination, str):
            same = origin.strip().lower() == destination.strip().lower()
        if same:
            return jsonify({"error": "Origin and destination must differ "
                                     "(use trip_type='training' for circuit flights)."}), 400

    # A circular trip without intermediate stops is just a retour; rejecting it
    # here keeps the two types distinct (and the sim's single-leg path never
    # sees 'circular').
    if trip_type == 'circular' and not stops:
        return jsonify({"error": "A circular trip needs at least one intermediate stop. "
                                 "For a there-and-back flight, pick Return."}), 400

    # Any uncaught exception below would otherwise render Flask's HTML 500 page,
    # which breaks the browser's JSON parser and surfaces as an opaque failure.
    # Keep the response shape consistent so the UI can show a real error.
    try:
        if isinstance(origin, dict) and isinstance(destination, dict):
            result = simulator.simulate_by_coords(plane_id, origin, destination, charger_id, trip_type, plane_obj, charger_obj, stops)
        else:
            result = simulator.simulate(plane_id, origin, destination, charger_id, trip_type, plane_obj, charger_obj)
    except (OverflowError, ValueError, ZeroDivisionError, KeyError, TypeError) as e:
        # Defense in depth: an inline plane/charger object missing a field the
        # simulator expects would otherwise escape as Flask's HTML 500 page and
        # break the browser's JSON parser. Surface it as JSON instead.
        return jsonify({"error": f"Simulation failed: {type(e).__name__}: {e}"}), 500
    return jsonify(result)


@app.route('/api/share', methods=['POST'])
def api_share_create():
    """Persist the current route-state blob and return a short link to it.
    Body is {"state": {...}} — the object CNSShare.currentState() emits. We
    store it verbatim (schema-agnostic) keyed by a short slug."""
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not isinstance(body.get('state'), dict):
        return jsonify({'error': 'Expected JSON body {"state": {...}}.'}), 400
    state = body['state']
    if len(json.dumps(state).encode('utf-8')) > shares.MAX_STATE_BYTES:
        return jsonify({'error': 'Route state too large to share.'}), 413
    try:
        slug = shares.save_state(state)
    except Exception:
        app.logger.exception('Share save failed')
        return jsonify({'error': 'Could not create share link.'}), 500
    url = request.host_url.rstrip('/') + '/s/' + slug
    return jsonify({'slug': slug, 'url': url})


@app.route('/api/import', methods=['POST'])
def api_import():
    """Token-gated import: a normalized flight payload in, a build-share link out.
    Public endpoint (bypasses the session gate) but enforces a bearer token so a
    portable skill can post without the interactive login. Stores the assembled
    build blob in the shares DB and returns the /s/<slug> link + a report."""
    auth = request.headers.get('Authorization', '')
    token = auth[7:] if auth.startswith('Bearer ') else ''
    if not _IMPORT_TOKEN or not hmac.compare_digest(token, _IMPORT_TOKEN):
        return jsonify({'error': 'Invalid or missing import token.'}), 401

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({'error': 'Expected a JSON object body.'}), 400
    try:
        flight_import.validate_normalized(payload)
    except ValueError as e:
        return jsonify({'error': str(e)}), 400

    planes_by_id = {p['id']: p for p in simulator.planes}
    blob, import_report = flight_import.build_blob(payload, airport_resolver.resolve, planes_by_id)

    if len(json.dumps(blob).encode('utf-8')) > shares.MAX_STATE_BYTES:
        return jsonify({'error': 'Imported build is too large to share.'}), 413
    try:
        slug = shares.save_state(blob)
    except Exception:
        app.logger.exception('Import share save failed')
        return jsonify({'error': 'Could not create import link.'}), 500

    url = request.host_url.rstrip('/') + '/s/' + slug
    return jsonify({'url': url, 'slug': slug, 'report': import_report})


@app.route('/api/admin/sync-catalog', methods=['POST'])
def sync_catalog():
    """Pull the aircraft catalog from Notion into data/planes.generated.json.
    Admin / automation only — authorized solely by a bearer token
    (`Authorization: Bearer $CNS_SYNC_TOKEN`), mirroring /api/import. There is
    deliberately NO user-facing trigger: which aircraft are available must not be
    a UI control, so a logged-in session alone does not authorize. Triggered by
    the nightly systemd timer, the CLI, or an authorized curl. Returns the sync
    report — 200 success, 401 unauthorized, 502 (with `abort`) when it won't write."""
    auth = request.headers.get('Authorization', '')
    token = auth[7:] if auth.startswith('Bearer ') else ''
    if not (_SYNC_TOKEN and hmac.compare_digest(token, _SYNC_TOKEN)):
        return jsonify({'error': 'Not authorized to sync the catalog.'}), 401

    rc, report = notion_sync.sync()
    if rc == 0 and not report.get('abort'):
        # Refresh THIS worker now so it serves the new catalog immediately;
        # other workers pick it up via mtime on their next request.
        simulator.maybe_reload_planes()
    return jsonify(report), (200 if rc == 0 else 502)


@app.route('/api/report.pdf', methods=['POST'])
def report_pdf():
    """Browser POSTs a fully-computed plan; we typeset it and stream a PDF back.
    See report.py for the payload shape. Returns 400 if payload is empty, 500
    if the WeasyPrint pipeline blows up (with a JSON error message)."""
    payload = request.get_json(silent=True) or {}
    if not payload.get('airports'):
        return jsonify({'error': 'Nothing to report — add at least one flight first.'}), 400
    try:
        css_url = url_for('static', filename='report.css')
        pdf_bytes = generate_pdf(payload, css_url=css_url, request_root=request.url_root)
    except RuntimeError as e:
        # Missing dependency: surface the message verbatim so the operator sees it.
        return jsonify({'error': str(e)}), 500
    except Exception:
        # Full traceback to the server log; only a generic message to the client
        # (raw exception text can leak filesystem paths / internals).
        app.logger.exception('PDF generation failed')
        return jsonify({'error': 'PDF generation failed — see the server log for details.'}), 500

    filename = f'nrg2fly-charging-plan-{datetime.now().strftime("%Y-%m-%d")}.pdf'
    return Response(
        pdf_bytes,
        mimetype='application/pdf',
        headers={'Content-Disposition': f'attachment; filename="{filename}"'},
    )


@app.route('/api/report.xlsx', methods=['POST'])
def report_xlsx():
    """Browser POSTs the whole-DC plan; we build a standardised, responsive XLSX
    workbook and stream it back. See spreadsheet.py for the format. Returns 400
    if the payload is empty, 500 (JSON error) if the builder fails."""
    payload = request.get_json(silent=True) or {}
    if not payload.get('airports'):
        return jsonify({'error': 'Nothing to export — add at least one flight first.'}), 400
    try:
        xlsx_bytes = generate_xlsx(payload)
    except RuntimeError as e:
        # Missing dependency (openpyxl): surface verbatim.
        return jsonify({'error': str(e)}), 500
    except Exception:
        app.logger.exception('Spreadsheet generation failed')
        return jsonify({'error': 'Spreadsheet generation failed — see the server log for details.'}), 500

    filename = f'nrg2fly-charging-plan-{datetime.now().strftime("%Y-%m-%d")}.xlsx'
    return Response(
        xlsx_bytes,
        mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers={'Content-Disposition': f'attachment; filename="{filename}"'},
    )


if __name__ == '__main__':
    # Dev convenience only. In production the app is served by gunicorn (app:app),
    # which never runs this block. Debug is OFF unless you opt in via FLASK_DEBUG=1.
    app.run(host='127.0.0.1',
            port=int(os.environ.get('PORT', '5055')),
            debug=os.environ.get('FLASK_DEBUG') == '1')
