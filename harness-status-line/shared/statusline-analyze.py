#!/usr/bin/env python3
"""Status-line analyzer shared by all harnesses (Claude Code, Qwen Code, mcode, OpenCode, pi).

Two kinds of connection (the API endpoint a harness talks to, keyed by host):
  * limited  - a subscription with 5h/weekly limits (Claude Code passes rate_limits): load matrix + burn speed,
               calibrated to the weekly limit % (the original Claude analysis below, files in the connection's folder ~/.local/state/harness-status-line/api.anthropic.com/);
  * free / metered - no limits (own gateway, pay-per-token): load matrix in tokens (free) or USD (metered) and
               a SPEED matrix - how fast the models answer in each hour of the week vs their own median, pooled
               over models = the load of the endpoint. Files in ~/.local/state/harness-status-line/<host>/conn.
Every connection (provider) has its own folder there; harnesses that share an endpoint share its folder.
Every connection also gets the speed matrix and per-model median speeds (Claude: the colour of the speed).

  statusline-analyze.py              daily profile (background, nice 19) of every Claude account in turn
  statusline-analyze.py --account KEY   the same for one account only (the status line passes its own)
  statusline-analyze.py --quarantine-history [--account KEY] [--dry-run]
                                     moves the stale rows of the limit history aside (history.quarantine-<stamp>, with a backup)
  statusline-analyze.py --collect    fast collector (every ~5 min): activity hours of ALL sessions (VS Code
                                     extension, OpenCode, pi, ...), current pace and speed per connection -> tmpfs

Claude accounts: ~/.claude is the default account (connection `api.anthropic.com`); every other Claude Code profile
~/.claude-<name> (CLAUDE_CONFIG_DIR) is its own account = its own connection `api.anthropic.com_claude-<name>` with
its own limit history, token axis, profile and state in ~/.local/state/harness-status-line/<connection>/.

Claude part: weekly token-COST profile in 1-hour slots, calibrated to the weekly limit %.

Reads Claude Code transcripts (read-only, incrementally: only bytes added since the last run),
weights every assistant message by price (per model and token type) and buckets it into the
168 hourly slots of a week. The weekly limit % is account-wide, so the absolute scale
("% of the weekly limit per USD") is calibrated from this week's cost vs the current wk%.

Writes ~/.local/state/harness-status-line/api.anthropic.com/profile (shell-readable) and profile.json (inspection).
Run in the background once a day by statusline-command.sh. stdlib only.
usage: statusline-analyze.py [--wk-x100 N --reset EPOCH]   (override calibration, for tests; not persisted)
       statusline-analyze.py --burn   (read-only report: does the burn rate differ by candidate window / hour / weekday / day?)
       statusline-analyze.py --hypothesis [--account KEY]   (read-only: the time-of-day candidates, index + CI, have/need of the gate, verdict; the daily run writes them to hypothesis.json)
       statusline-analyze.py --burn-table [--account KEY]   (read-only: ONE table, 2-hour UTC blocks x weekday, each cell two lines: wk and 5h index with a range; [--width N] splits it in two stacked tables when narrower than 153)
"""
import bisect, calendar, collections, dataclasses, datetime, fcntl, glob, itertools, json, math, os, random, re, shutil, subprocess, sys, time

HOME = os.path.expanduser('~')
HSL_STATE = os.path.join(HOME, '.local/state/harness-status-line')        # durable data; one folder per CONNECTION (provider = endpoint host)
ANTHROPIC = 'api.anthropic.com'


def discover_accounts():
    """[(connection key, config dir)]: the default Claude account ~/.claude (key = the host) and every other
    Claude Code profile ~/.claude-<name> that has transcripts (CLAUDE_CONFIG_DIR profile; key = host + '_' + dir name).
    Each profile is a separate account: its own limits, tokens and profile folder (one folder per connection)."""
    out = [(ANTHROPIC, os.path.join(HOME, '.claude'))]
    for d in sorted(glob.glob(os.path.join(HOME, '.claude-*'))):
        if os.path.isdir(os.path.join(d, 'projects')):
            out.append((re.sub(r'[^a-z0-9.-]', '_', ('%s_%s' % (ANTHROPIC, os.path.basename(d)[1:])).lower()), d))
    return out


def account_arg(argv):
    """`--account KEY` -> KEY (default: the default account)."""
    return argv[argv.index('--account') + 1] if '--account' in argv and argv.index('--account') + 1 < len(argv) else ANTHROPIC


ACCOUNTS = discover_accounts()
ACCT = account_arg(sys.argv[1:])                                 # the account this run works on
if ACCT not in dict(ACCOUNTS):
    raise SystemExit('unknown account %r (known: %s)' % (ACCT, ', '.join(k for k, _ in ACCOUNTS)))
CLAUDE = dict(ACCOUNTS)[ACCT]                                    # the harness's own dir: transcripts only, nothing of ours is kept there
PROJECTS = os.path.join(CLAUDE, 'projects')
ANTH_DIR = os.path.join(HSL_STATE, ACCT)                         # the Claude account (limited connection): limit axis, token axis, cost profile
STATE = os.path.join(ANTH_DIR, 'analyze-state.json')
OUT = os.path.join(ANTH_DIR, 'profile')
MEASURES = os.path.join(ANTH_DIR, 'measures.jsonl')              # one record per completed UTC day (long-term log)
STATE_VERSION = 7                # 5: per-message start/end (speed); 6: + cache write 1h (5m = cw - cw1h); 7: + effort, speed, thinking
HISTORY = os.path.join(ANTH_DIR, 'history')            # LIMIT axis: "epoch wk_x100 5h_x100 wk_reset 5h_reset [session_tag]" (older rows: 5 columns; `-` = unknown; the tag = the writer session, 8 chars)
WKRESET = os.path.join(ANTH_DIR, 'wkreset')            # "weekly_reset_epoch epoch wk_x100": a manual reset of the limits noted by the status line
RESET_DROP = 300                 # x100: a wk% drop this big within one weekly window = manual reset (history has 1-point backward steps = noise)
PERSIST_SECONDS = 1800           # a drop is a genuine reset only if the series stays low this long after it (a stale replay returns within seconds)
TOKENS = os.path.join(ANTH_DIR, 'tokens')              # TOKEN axis: raw tokens per 5-min bucket, model, effort, speed (never trimmed)
TOK_FIELDS = ('input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h')
TOK_BUCKET = 300
# OUTSIDE USE: the limits are account-wide, the transcripts are this machine's (+ imports). Copies of another machine's
# ~/.claude/projects go to IMPORTS/<host>/ (any tree of *.jsonl): their messages count as mine (cost, matrices,
# calibration), their tokens go to their own axis TOKENS@<host>. Use nobody imported shows as an excess of the 5h%
# step over the local cost: hours far above the median 5h%-per-$ are flagged and kept out of calibration and the fit.
IMPORTS = os.path.join(HSL_STATE, 'imports')
OUT_MIN_USD, OUT_RATIO, OUT_MIN_PTS = 1.0, 2.0, 3.0   # median over hours with >= $1; flag: 5h step > 2x expected and >= 3 points over it
OUT_MIN_HOURS = 24              # no flags until the median rests on this many hours (outside use must stay the minority)
SLOT, SLOTS = 3600, 168          # 1-hour grid; 168 slots = one week. slot index = (epoch // 3600) % 168
KEEP_DAYS, PROFILE_DAYS, FROZEN_DAYS = 15, 14, 120   # frozen = per-slot cost kept after per-message detail expires
HSL_CFG = os.path.join(HSL_STATE, 'config.json')                  # optional overrides (billing, prices); the old ~/.config/harness-status-line/connections.json is read when this one is missing
HSL_CFG_OLD = os.path.join(HOME, '.config/harness-status-line/connections.json')
COLLECT_STOP_AFTER = 3                                           # consecutive collector crashes before it stops for good
SPEED_DAYS = 42                  # speed matrix window (needs more weeks than the load: one hour of the week = 1 sample/week)
SPEED_MIN_N = 5                  # an hour of the week with fewer responses than this has no speed data ('.' in the modes line)
SPEED_K = 4.0                    # pseudo-requests at index 1 per hour of the week (shrinkage of the speed matrix)
MIN_OUT, MIN_DUR = 50, 1.0       # a response counts for speed only from 50 output tokens and 1 s
BUSY, LIGHT = 0.92, 1.08         # speed index thresholds of the load modes (busy = slower than usual)

# USD per 1M tokens: input, output, cache read, cache write 5m, cache write 1h. First match wins.
# Source: Anthropic price table. ASSUMED (not in the table): cache write 1.25x / 2x of input,
# Haiku 5.5 cache read 0.1x. Only ratios matter - the absolute scale is calibrated against wk%.
PRICES = [
    ('opus-5-5',  (4.00, 20.00, 0.20, 5.00, 8.00)),
    ('opus-5',    (5.00, 25.00, 0.50, 6.25, 10.00)),
    ('opus-4',    (5.00, 25.00, 0.50, 6.25, 10.00)),
    ('sonnet-5',  (2.00, 10.00, 0.20, 2.50, 4.00)),     # sonnet-5 and sonnet-5-5
    ('sonnet-4',  (3.00, 15.00, 0.30, 3.75, 6.00)),
    ('haiku-5',   (0.10, 0.50, 0.01, 0.125, 0.20)),
    ('haiku-4',   (1.00, 5.00, 0.10, 1.25, 2.00)),
]
DEFAULT_PRICE = (2.00, 10.00, 0.20, 2.50, 4.00)


def price_for(model):
    for key, p in PRICES:
        if key in (model or ''):
            return p
    return DEFAULT_PRICE


def cost(u, p):
    cc = u.get('cache_creation') or {}
    w5, w1 = cc.get('ephemeral_5m_input_tokens'), cc.get('ephemeral_1h_input_tokens')
    if w5 is None and w1 is None:
        w5, w1 = u.get('cache_creation_input_tokens') or 0, 0
    return ((u.get('input_tokens') or 0) * p[0] + (u.get('output_tokens') or 0) * p[1]
            + (u.get('cache_read_input_tokens') or 0) * p[2] + (w5 or 0) * p[3] + (w1 or 0) * p[4]) / 1e6


# Exploratory only (derive_hourly, docs/analyses/hour-lambda.py): the profile carries no hour factors (docs/analysis-model-a2.md, decision 8)
PRELIM_PAIRS = 8                # derive_hourly: min wk pairs
HOUR_LAMBDA = 0.3               # ridge of the hour-of-day fit (pulls an hour toward 'average' when it has little cost)
HOUR_MIN_USD = 10.0             # an hour (smoothed over +-1 h, weekday/weekend apart) with less cost than this has no data
MODE_BAND = 0.15                # factor >= 1+band -> peak, <= 1-band -> eco, between -> normal


def model_key(m):
    return re.sub(r'-\d{8}$', '', (m or 'unknown').replace('claude-', ''))


@dataclasses.dataclass
class HistoryRow:
    """One valid `history` line. `stale` = a dip (a lower reading that returns to the old level within PERSIST_SECONDS, i.e.
    a replay) or a PENDING drop (not yet old enough to tell); `pending` = only the latter (a dip is quarantined, a pending
    drop is not); `credit` = the points x100 a PERSISTENT drop (genuine manual reset) at this row handed back."""
    t: int
    wk: int
    five: int | None
    wk_reset: int | None
    five_reset: int | None
    tag: str | None
    stale: bool = False
    pending: bool = False
    credit: int = 0


def parse_history_line(text):
    """'epoch wk_x100 [5h_x100 [wk_reset [5h_reset [tag]]]]' -> HistoryRow, or None for a malformed line (NUL bytes,
    non-numeric epoch / wk). `-` or a non-number in an optional column = unknown."""
    p = text.split()
    num = lambda i: int(p[i]) if len(p) > i and p[i].isascii() and p[i].isdigit() else None
    if num(0) is None or num(1) is None:
        return None
    tag = p[5] if len(p) > 5 and re.fullmatch(r'[a-z0-9]{1,16}', p[5]) else None
    return HistoryRow(num(0), num(1), num(2), num(3), num(4), tag)


def flag_series(rows, level, window):
    """The dips / pending drops / credited resets of ONE limit series: rows (in file order) of one window (`window(row)`: the
    reset time, None = unknown, not judged) are compared with the running maximum of their window (`level(row)`, None = not in
    the series). A lower row is a dip; a drop of >= RESET_DROP is a genuine reset only if the window's next PERSIST_SECONDS of
    rows never come back within RESET_DROP of the old maximum (rule a; a window that ended earlier: judged on the rows it has).
    Rule b: even then it is a replay (a dip) when the first later row above the plateau is EXACTLY the old maximum - the writer
    records every whole-% step, so a real climb shows intermediate values, and a one-step return means the counter never moved
    (a stale writer's constant plateau after the live one stopped). The end of the file with less data than that = PENDING.
    -> (dip row indexes, pending row indexes, {row index: credited points})."""
    groups, last_window = {}, None
    for i, r in enumerate(rows):
        w, v = window(r), level(r)
        if w is not None and v is not None:
            groups.setdefault(w, []).append(i)
            last_window = w
    dips, pending, credits = set(), set(), {}
    for w, grp in groups.items():
        base, n = level(rows[grp[0]]), len(grp)
        for k, i in enumerate(grp):
            v = level(rows[i])
            if v >= base:
                base = v
                continue
            if base - v < RESET_DROP:                   # a small backward step: noise, never a reset
                dips.add(i)
                continue
            returned, covered = False, False            # covered = the series is known for PERSIST_SECONDS after the drop
            for j in range(k + 1, n):
                dt = rows[grp[j]].t - rows[i].t
                if dt > PERSIST_SECONDS:
                    covered = True
                    break
                if base - level(rows[grp[j]]) < RESET_DROP:
                    returned = True
                    break
            if returned:
                dips.add(i)
            elif covered or w != last_window:
                above = next((level(rows[grp[j]]) for j in range(k + 1, n) if level(rows[grp[j]]) > v), None)
                if above == base:                       # rule b: a one-step exact return to the old maximum
                    dips.add(i)
                    continue
                credits[i] = base - v
                base = v
            else:
                pending.add(i)
    return dips, pending, credits


def flag_history_rows(rows):
    """Sets `stale` / `pending` / `credit` on the rows (in place): the weekly series per wk_reset, the 5h series per 5h_reset."""
    wk_dips, wk_pending, credits = flag_series(rows, lambda r: r.wk, lambda r: r.wk_reset or None)
    f_dips, f_pending, _ = flag_series(rows, lambda r: r.five, lambda r: r.five_reset or None)
    dips, pending = wk_dips | f_dips, (wk_pending | f_pending)
    for i, r in enumerate(rows):
        r.stale = i in dips or i in pending
        r.pending = i in pending and i not in dips
        r.credit = 0 if r.stale else credits.get(i, 0)


def split_lines(data):
    """The lines of `data` (bytes) with their newlines, exactly as they are (no other character splits a line)."""
    return re.findall(rb'[^\n]*\n|[^\n]+', data)


def classify_history(data):
    """Every line of the history bytes as (raw line incl. the newline, HistoryRow or None if malformed / blank), flags set
    (flag_history_rows)."""
    lines = [(raw, parse_history_line(raw.decode('utf-8', 'replace'))) for raw in split_lines(data)]
    flag_history_rows([r for _, r in lines if r])
    return lines


def load_history_lines(path=None):
    """classify_history of the history file (a missing file = no lines). The one reader of the limit axis: every analysis
    reads through it (read_history_rows)."""
    try:
        with open(path or HISTORY, 'rb') as f:
            return classify_history(f.read())
    except OSError:
        return []


def read_history_rows(path=None):
    """The valid rows of the history in file order (HistoryRow, flags set); malformed lines are skipped."""
    return [r for _, r in load_history_lines(path) if r]


def read_samples():
    """The valid history rows (HistoryRow: t, wk, five; `stale` rows are dips / pending drops, see flag_series)."""
    return read_history_rows()


def solve(A, b):
    n = len(b)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for i in range(n):
        piv = max(range(i, n), key=lambda r: abs(M[r][i]))
        if abs(M[piv][i]) < 1e-12:
            return None
        M[i], M[piv] = M[piv], M[i]
        d = M[i][i]
        for r in range(n):
            if r != i and M[r][i]:
                f = M[r][i] / d
                Mr, Mi = M[r], M[i]
                for c in range(i, n + 1):
                    Mr[c] -= f * Mi[c]
    return [M[i][n] / M[i][i] for i in range(n)]


# ---- exploratory: hour-of-day burn factors (derive_hourly; NOT on the profile path, which is flat: docs/analysis-model-a2.md) ----
def _dh(sw):
    t = sw * SLOT
    return (t % 86400) // 3600, (t % 86400) // SLOT, ((t // 86400 + 3) % 7 + 1) > 5      # hour, half-hour of day, weekend?


def same_five_window(a, b):
    """True when two history rows carry the same KNOWN 5h reset time: only then is `b.five - a.five` a step of one 5h window
    (a rollover can leave the new window's level at or above the old one's; an unknown reset cannot rule that out)."""
    return bool(a.five_reset) and a.five_reset == b.five_reset


def build_pairs(samples, buckets, skip=()):
    """One row per interval between consecutive history samples and per limit (wk, 5h):
    observed % step y and the token cost spent in the interval per week-slot. Samples = HistoryRow (read_samples); a pair
    with a stale endpoint (dip / pending drop) is not formed, so no pair bridges a dip either."""
    pairs = []
    for a, b in zip(samples, samples[1:]):
        if a.stale or b.stale:                       # a dip or a pending drop: never a pair across it
            continue
        (t1, w1, f1), (t2, w2, f2) = (a.t, a.wk, a.five), (b.t, b.wk, b.five)
        dt = t2 - t1
        if dt <= 0:
            continue
        cs = {}
        for sl in range(t1 // SLOT, (t2 - 1) // SLOT + 1):
            ov = min(t2, (sl + 1) * SLOT) - max(t1, sl * SLOT)
            if ov > 0 and sl in buckets:
                cs[sl % SLOTS] = cs.get(sl % SLOTS, 0.0) + buckets[sl] * ov / SLOT
        if not cs or any(sl in skip for sl in range(t1 // SLOT, (t2 - 1) // SLOT + 1)):   # outside use: not my cost
            continue
        if dt <= 10800 and w2 >= w1:
            pairs.append({'lim': 'wk', 'y': (w2 - w1) / 100.0, 'cs': cs, 'day': t1 // 86400})
        if f1 is not None and f2 is not None and dt <= 18000 and f2 >= f1 and same_five_window(a, b):   # a new 5h window: skip
            pairs.append({'lim': '5h', 'y': (f2 - f1) / 100.0, 'cs': cs, 'day': t1 // 86400})
    for lim in ('wk', '5h'):        # each limit in its own units -> divide by its mean burn per $, so they can be pooled
        P = [p for p in pairs if p['lim'] == lim]
        sy, sc = sum(p['y'] for p in P), sum(sum(p['cs'].values()) for p in P)
        k = sy / sc if sy > 0 and sc > 0 else None
        for p in P:
            p['yn'] = p['y'] / k if k else None
    return [p for p in pairs if p.get('yn') is not None]


def fit_grid(pairs, binmap, nb, lam_rel):
    A, b = {}, [0.0] * nb
    diag = [0.0] * nb
    for p in pairs:
        c = {}
        for sw, v in p['cs'].items():
            c[binmap[sw]] = c.get(binmap[sw], 0.0) + v
        for i, ci in c.items():
            b[i] += ci * p['yn']
            for j, cj in c.items():
                A[(i, j)] = A.get((i, j), 0.0) + ci * cj
            diag[i] += ci * ci
    lam = lam_rel * (sum(diag) / nb or 1.0)
    M = [[A.get((i, j), 0.0) + (lam if i == j else 0.0) for j in range(nb)] for i in range(nb)]
    th = solve(M, [b[i] + lam for i in range(nb)])
    return [max(t, 0.0) for t in th] if th else [1.0] * nb


def derive_hourly(pairs):
    """EXPLORATORY (docs/analyses/hour-lambda.py; nothing of it reaches the profile, decision 8 of docs/analysis-model-a2.md):
    hour-of-day factors per hour of the week (weekday / weekend apart) from build_pairs: the burn per $ of every hour of the day
    (ridge fit, then averaged over the hour and its two neighbours, weighted by cost). An hour is labelled peak if its factor is
    >= 1+MODE_BAND, eco if <= 1-MODE_BAND, else normal; an hour with too little cost has no data (factor 0, neutral normal).
    -> {hourly_x100, mode_factors, windows_utc, hourly_factor_utc}; None when there is nothing to fit. Changes no state."""
    if sum(1 for p in pairs if p['lim'] == 'wk') < PRELIM_PAIRS:
        return None
    bm = [_dh(sw)[2] * 24 + _dh(sw)[0] for sw in range(SLOTS)]
    th = fit_grid(pairs, bm, 48, HOUR_LAMBDA)
    cost = [0.0] * 48
    for p in pairs:
        for sw, v in p['cs'].items():
            cost[bm[sw]] += v
    nb = lambda b, j: b // 24 * 24 + (b % 24 + j) % 24
    f = []
    for b in range(48):
        c = sum(cost[nb(b, j)] for j in (-1, 0, 1))
        f.append(sum(cost[nb(b, j)] * th[nb(b, j)] for j in (-1, 0, 1)) / c if c >= HOUR_MIN_USD else None)
    have = sorted((f[b], sum(cost[nb(b, j)] for j in (-1, 0, 1))) for b in range(48) if f[b] is not None)
    half, acc, ref = sum(w for _, w in have) / 2.0, 0.0, 1.0
    for v_, w_ in have:                                   # 1.0 = the TYPICAL hour (cost-weighted median of the hours with data)
        acc += w_
        if acc >= half:
            ref = v_ or 1.0
            break
    hf, mm = [0] * SLOTS, []
    for sw in range(SLOTS):
        v = f[bm[sw]]
        if v is None:
            mm.append(1)                                   # no data: neutral normal (decided 2026-11-17; the published peak was removed for Claude Code)
            continue
        v = min(max(v / ref, 0.3), 3.0)
        hf[sw] = int(round(v * 100))
        mm.append(2 if v >= 1 + MODE_BAND else 0 if v <= 1 - MODE_BAND else 1)
    th3 = fit_grid(pairs, mm, 3, 0.3)
    c3 = [0.0] * 3
    for p in pairs:
        for sw, v in p['cs'].items():
            c3[mm[sw]] += v
    ref = th3[1] if c3[1] > 0 and th3[1] > 0 else (sum(t * c for t, c in zip(th3, c3)) / (sum(c3) or 1.0) or 1.0)
    mfac = [round(min(max(th3[m] / ref, 0.3), 3.0), 2) if c3[m] > 0 else 1.0 for m in range(3)]
    runs = {'weekday': {}, 'weekend': {}}                 # mode -> windows (UTC hours) of the days, where there is data
    for we, dt in ((0, 'weekday'), (1, 'weekend')):
        row = [None if f[we * 24 + h] is None else (2 if f[we * 24 + h] / ref >= 1 + MODE_BAND else 0 if f[we * 24 + h] / ref <= 1 - MODE_BAND else 1) for h in range(24)]
        h = 0
        while h < 24:
            if row[h] is None:
                h += 1
                continue
            e = h
            while e + 1 < 24 and row[e + 1] == row[h]:
                e += 1
            runs[dt].setdefault(('eco', 'normal', 'peak')[row[h]], []).append('%02d-%02d' % (h, e + 1))
            h = e + 1
    return {'hourly_x100': hf, 'mode_factors': mfac, 'windows_utc': runs,
            'hourly_factor_utc': {dt: [round(f[we * 24 + h] / ref, 2) if f[we * 24 + h] is not None else None for h in range(24)]
                                  for we, dt in ((0, 'weekday'), (1, 'weekend'))}}


def iso_ts(ts):
    return datetime.datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp()


def scan(path, st, host=None):
    """Incremental read of one Claude transcript. msgs[id] = [slot, cost, model, in, out, cache_read, cache_write,
    start, end, cache_write_1h, effort, speed, thinking]: start = the previous entry (the request), end = the last
    streamed copy -> response speed; cache_write = 5m + 1h; effort = reasoning effort of the request (low..max, '-' if
    absent), speed = 'standard' or 'fast' (fast mode), thinking = thinking tokens (part of output); + host for
    imported transcripts (local records have 13 fields)."""
    size = os.path.getsize(path)
    rec = st['files'].get(path)
    off = rec[1] if rec and rec[0] <= size else 0
    prev_t = rec[2] if rec and rec[0] <= size and len(rec) > 2 else None
    if off >= size:
        return
    with open(path, 'rb') as f:
        f.seek(off)
        data = f.read()
    end = data.rfind(b'\n')
    if end < 0:
        return
    msgs = st['msgs']
    for line in data[:end + 1].split(b'\n'):
        if b'"timestamp"' not in line:
            continue
        has_u = b'"usage"' in line
        if not has_u and b'"type":"user"' not in line:
            continue
        try:
            d = json.loads(line)
            if d.get('type') not in ('user', 'assistant'):
                continue
            t = iso_ts(d['timestamp'])
        except Exception:
            continue
        m = d.get('message') or {}
        u, mid = m.get('usage'), m.get('id')
        if d.get('type') != 'assistant' or not u or not mid or m.get('model') == '<synthetic>':
            prev_t = t
            continue
        c = cost(u, price_for(m.get('model')))
        prev = msgs.get(mid)
        start = prev[7] if prev is not None and len(prev) > 8 else (prev_t or t)
        if prev is None or c >= prev[1]:          # streamed copies of one message: keep the fullest
            cc = u.get('cache_creation') or {}
            w1 = cc.get('ephemeral_1h_input_tokens') or 0
            cw = ((cc.get('ephemeral_5m_input_tokens') or 0) + w1) or (u.get('cache_creation_input_tokens') or 0)
            msgs[mid] = [int(t) // SLOT, c, model_key(m.get('model')), u.get('input_tokens') or 0,
                         u.get('output_tokens') or 0, u.get('cache_read_input_tokens') or 0, cw, start, t, w1,
                         str(d.get('effort') or '-'), str(u.get('speed') or '-'),
                         (u.get('output_tokens_details') or {}).get('thinking_tokens') or 0] + ([host] if host else [])
        elif len(prev) > 8:
            prev[8] = max(prev[8], t)
        prev_t = t
    st['files'][path] = [size, off + end + 1, prev_t]


def last_limits():
    """(wk_x100, reset_epoch) from the newest settled history row that carries the reset time."""
    res = None
    for r in read_history_rows():
        if r.wk_reset is not None and not r.stale:
            res = (r.wk, r.wk_reset)
    return res


def wk_credit_of(rw):
    """Points x100 of the weekly limit handed back by manual resets inside the weekly window that ends at rw: the sum of the
    PERSISTENT wk% drops >= RESET_DROP within that window (flag_series: a replay dip or a pending drop is not credited; a real
    weekly reset changes the reset time). A reset may be partial (one model, e.g. Fable: its use is taken off the weekly
    limit). Calibration counts wk% + credit as the use of the week, so it stays comparable with the cost of the whole week."""
    return sum(r.credit for r in read_history_rows() if r.wk_reset == rw)


def utc_text(epoch):
    return datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')


def free_stamp(paths, stamp):
    """The stamp (or stamp + '-N') for which no `<path>-<stamp>` exists yet: a quarantine run never overwrites a file."""
    for n in itertools.count():
        s = stamp if n == 0 else '%s-%d' % (stamp, n)
        if not any(os.path.lexists('%s-%s' % (p, s)) for p in paths):
            return s


def plan_wkreset(data, rows):
    """Indexes of the `wkreset` lines (`rwe epoch wk_x100`) that no persistent or pending drop of the history explains: the same
    weekly window, the same wk after the reset, a row written within an hour after the noted response. Unparsable lines stay."""
    settled = [r for r in rows if not (r.stale and not r.pending) and (r.credit or r.pending)]
    moved = []
    for i, raw in enumerate(split_lines(data)):
        p = raw.decode('utf-8', 'replace').split()
        if len(p) < 3 or not all(x.isascii() and x.isdigit() for x in p[:3]):
            continue
        rwe, t, wk = int(p[0]), int(p[1]), int(p[2])
        if not any(r.wk_reset == rwe and r.wk == wk and 0 <= r.t - t <= 3600 for r in settled):
            moved.append(i)
    return moved


def write_new_file(path, data):
    with open(path, 'xb') as f:                      # 'x': never overwrites
        f.write(data)


def replace_with(path, data, mode_from):
    """Atomic replace: temp file in the same folder + os.replace; the mode of `mode_from` is kept."""
    tmp = '%s.tmp-%d' % (path, os.getpid())
    with open(tmp, 'xb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    shutil.copymode(mode_from, tmp)
    os.replace(tmp, path)


def quarantine_history(history_path, wkreset_path, dry_run=False, stamp=None, out=print):
    """`--quarantine-history`: moves the stale rows of the limit axis aside, never deleting data.
    Flagged = the DIPS of flag_series (replays; NOT the pending drops at the tail) and malformed / NUL lines. With dry_run it
    only prints the plan. Otherwise: history.bak-<stamp> (a copy, mtime kept), history.quarantine-<stamp> (the flagged lines
    verbatim), history rewritten without them (temp file + os.replace; the bytes a status line appended since the read are
    carried over; what it appends in the last instant between that read and the replace is lost - a residual race, so run it
    when no CLI session is working). The wkreset lines no persistent drop explains go to wkreset.quarantine-<stamp> (with a
    backup). Other files are never touched. -> {'flagged': n, 'kept': n, 'wkreset_moved': n}."""
    if not os.path.exists(history_path):
        out('no history at %s' % history_path)
        return {'flagged': 0, 'kept': 0, 'wkreset_moved': 0}
    with open(history_path, 'rb') as f:
        data = f.read()
    lines = classify_history(data)
    rows = [r for _, r in lines if r]
    flagged = [i for i, (raw, r) in enumerate(lines)
               if (r.stale and not r.pending if r else raw.decode('utf-8', 'replace').strip())]   # a dip, or a malformed non-blank line
    drop = set(flagged)
    kept = [raw for i, (raw, _) in enumerate(lines) if i not in drop]
    dips = [lines[i][1] for i in flagged if lines[i][1]]
    wk_moved, wk_data, wk_lines = [], b'', []
    if os.path.exists(wkreset_path):
        with open(wkreset_path, 'rb') as f:
            wk_data = f.read()
        wk_lines = split_lines(wk_data)
        wk_moved = plan_wkreset(wk_data, rows)
    out('history: %d lines, %d valid rows; to quarantine: %d (%d dips of stale replays, %d malformed lines); %d lines remain' % (
        len(lines), len(rows), len(flagged), len(dips), len(flagged) - len(dips), len(kept)))
    if dips:
        out('  the flagged rows: first %d (%s), last %d (%s)' % (dips[0].t, utc_text(dips[0].t), dips[-1].t, utc_text(dips[-1].t)))
    out('wkreset: %d of %d lines are not explained by a persistent drop and move aside' % (len(wk_moved), len([x for x in wk_lines if x.strip()])))
    for i in wk_moved:
        out('  ' + wk_lines[i].decode('utf-8', 'replace').rstrip())
    result = {'flagged': len(flagged), 'kept': len(kept), 'wkreset_moved': len(wk_moved)}
    if dry_run:
        out('dry run: nothing written')
        return result
    if not flagged and not wk_moved:
        out('nothing to do')
        return result
    stamp = free_stamp([history_path + '.bak', history_path + '.quarantine', wkreset_path + '.bak', wkreset_path + '.quarantine'],
                       stamp or datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S'))
    if flagged:
        shutil.copy2(history_path, '%s.bak-%s' % (history_path, stamp))     # exclusive-name checked above; mtime kept
        write_new_file('%s.quarantine-%s' % (history_path, stamp), b''.join(lines[i][0] for i in flagged))
        with open(history_path, 'rb') as f:                                  # carry over what a status line appended meanwhile
            f.seek(0, os.SEEK_END)
            if f.tell() < len(data):
                raise RuntimeError('%s shrank while it was read (%d -> %d bytes): nothing replaced' % (history_path, len(data), f.tell()))
            f.seek(len(data))
            extra = f.read()
        replace_with(history_path, b''.join(kept) + extra, history_path)
        out('history rewritten: %d lines moved to %s.quarantine-%s (backup %s.bak-%s)%s' % (
            len(flagged), history_path, stamp, history_path, stamp, '; %d bytes appended meanwhile carried over' % len(extra) if extra else ''))
    if wk_moved:
        shutil.copy2(wkreset_path, '%s.bak-%s' % (wkreset_path, stamp))
        write_new_file('%s.quarantine-%s' % (wkreset_path, stamp), b''.join(wk_lines[i] for i in wk_moved))
        moved = set(wk_moved)
        replace_with(wkreset_path, b''.join(x for i, x in enumerate(wk_lines) if i not in moved), wkreset_path)
        out('wkreset: %d lines moved to %s.quarantine-%s' % (len(wk_moved), wkreset_path, stamp))
    return result


def parse_tok_line(line):
    """One line of the token axis -> (bucket, model, effort, speed, msgs, [input, output, cache_read, cache_write_5m,
    cache_write_1h], thinking) or None. Current format = JSONL (see append_tokens); the legacy whitespace format
    ('epoch model effort speed msgs input output cache_read cache_write_5m cache_write_1h thinking', '#' header) is still read."""
    try:
        if line.startswith('{'):
            d = json.loads(line)
            return (int(d['t']), d['model'], d['effort'], d['speed'], int(d['msgs']), [int(d[k]) for k in TOK_FIELDS], int(d.get('thinking', 0)))
        p = line.split()
        if len(p) >= 11 and p[0].isdigit():
            return (int(p[0]), p[1], p[2], p[3], int(p[4]), [int(x) for x in p[5:10]], int(p[10]))
    except (ValueError, KeyError, TypeError):
        pass
    return None


def read_tokens(path=TOKENS):
    """Rows of the token axis (either format), in file order; a missing file = no rows."""
    try:
        with open(path) as f:
            for line in f:
                r = parse_tok_line(line)
                if r:
                    yield r
    except OSError:
        return


def tok_json(r):
    """A row as one JSONL line, readable by hand: ts = the bucket start in UTC, t = the same as epoch (the join key)."""
    d = {'t': r[0], 'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(r[0])), 'model': r[1], 'effort': r[2], 'speed': r[3],
         'msgs': r[4]}
    d.update(zip(TOK_FIELDS, r[5]))
    d['thinking'] = r[6]
    return json.dumps(d) + '\n'


def append_tokens(msgs, now, path=TOKENS, host=None):
    """TOKEN axis (raw, no prices): append completed 5-min buckets newer than the file's last one, one JSON object per
    line (JSONL), so the file can be read by hand: t/ts = bucket start (epoch / UTC), model, effort, speed, msgs, input,
    output, cache_read, cache_write_5m, cache_write_1h, thinking (part of output). Key = bucket x model x effort x speed.
    Kept forever (~150 lines a day); the LIMIT axis is HISTORY - join them by epoch for any analysis. A file in the legacy
    whitespace format is converted losslessly; the original is rotated, not deleted: '<file>.<epoch>'.
    host=None: this machine's messages; host='x': the messages imported from x (file TOKENS@x)."""
    try:
        with open(path) as f:
            head = f.readline()
        if head and not head.startswith('{'):
            rows = list(read_tokens(path))
            tmp = path + '.new'
            with open(tmp, 'w') as f:
                f.writelines(tok_json(r) for r in rows)
            os.rename(path, '%s.%d' % (path, int(now)))
            os.replace(tmp, path)
    except OSError:
        pass
    last = 0
    try:
        with open(path, 'rb') as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 4096))
            for line in f.read().decode('utf-8', 'replace').split('\n'):
                r = parse_tok_line(line)
                if r:
                    last = r[0]
    except OSError:
        pass
    upto = (int(now) - TOK_BUCKET) // TOK_BUCKET * TOK_BUCKET          # buckets ending >= 5 min ago are complete
    agg = {}
    for v in msgs.values():
        if len(v) < 13 or (v[13] if len(v) > 13 else None) != host:
            continue
        b = int(v[8]) // TOK_BUCKET * TOK_BUCKET
        if not (last < b < upto):
            continue
        a = agg.setdefault((b, v[2], v[10], v[11]), [0] * 7)
        a[0] += 1; a[1] += v[3]; a[2] += v[4]; a[3] += v[5]; a[4] += v[6] - v[9]; a[5] += v[9]; a[6] += v[12]
    if not agg:
        return 0
    with open(path, 'a') as f:
        for k, a in sorted(agg.items()):
            f.write(tok_json((k[0], re.sub(r'\s', '_', k[1]), re.sub(r'\s', '_', k[2]), re.sub(r'\s', '_', k[3]), a[0], a[1:6], a[6])))
    return len(agg)


def outside_use(now, msgs, unit=None, known=()):
    """Per hour (UTC slot of the sample's end) over the profile window: the 5h-limit step between consecutive history
    samples (<= 2 h apart; a drop = a new 5h window, its new value is the step) against the U (message_u of `unit`, plain $ by
    default) of the messages that ended in between (same 5h reset = same window). Median 5h%-per-U over hours with >= OUT_MIN_USD
    of U; an hour is flagged as outside use (another machine, claude.ai) when its step > OUT_RATIO x the expected one and by
    >= OUT_MIN_PTS points. Hours of the `known` windows (read_known_outside) are outside use by the owner's word: they are in
    `hours` but neither in the median nor flagged.
    -> (hours {slot: [d5h, dwk, U]}, flagged {slot: excess 5h points over the median}, median, known slots)."""
    unit = unit or PLAIN_USD
    since = now - PROFILE_DAYS * 86400
    rows = [(r.t, r.wk, r.five, r.five_reset) for r in read_history_rows()
            if r.five is not None and r.five_reset is not None and r.t >= since and not r.stale]   # only rows with the 5h reset (from 2026-11-12): older ones flap between sessions
    ends = sorted((v[8], message_u(v, unit)) for v in msgs.values() if len(v) > 8 and v[8] >= since - 7200)
    ts, cum = [e[0] for e in ends], list(itertools.accumulate(e[1] for e in ends))
    def spent(t1, t2):
        i, j = bisect.bisect_right(ts, t1), bisect.bisect_right(ts, t2)
        return (cum[j - 1] if j else 0.0) - (cum[i - 1] if i else 0.0)
    H = {}
    for a, b in zip(rows, rows[1:]):
        if not 0 < b[0] - a[0] <= 7200:
            continue
        h = H.setdefault(b[0] // SLOT, [0, 0, 0.0])
        h[0] += ((b[2] - a[2]) if b[3] == a[3] else b[2]) / 100.0      # points of the 5h limit (new window: from 0)
        h[1] += max(0, b[1] - a[1]) / 100.0                                    # points of the weekly limit
        h[2] += spent(a[0], b[0])
    known_slots = set(H) & known_hours(known)
    rs = [h[0] / h[2] for sl, h in H.items() if h[2] >= OUT_MIN_USD and sl not in known_slots]
    med = median(rs)
    flagged = {}
    if med and len(rs) >= OUT_MIN_HOURS:
        for sl, (d5, dwk, usd) in H.items():
            if sl not in known_slots and d5 > OUT_RATIO * med * usd + OUT_MIN_PTS:
                flagged[sl] = round(d5 - med * usd, 1)
    return H, flagged, med, known_slots


def active_rate(items, cov0, cur):
    """My usual intensity WHILE WORKING: units per active hour over slots [cov0, cur).
    items = (t, units). An hour is active from its first response to its end (the status line's 'act' rule),
    so idle hours do not dilute the average. -> (units per active hour, active hours)."""
    first, tot = {}, 0.0
    for t, u in items:
        s = int(t) // SLOT
        if cov0 <= s < cur:
            tot += u
            if s not in first or t < first[s]:
                first[s] = t
    hrs = sum(((s + 1) * SLOT - max(t, s * SLOT)) / SLOT for s, t in first.items())
    return (tot / hrs if hrs >= 1.0 else None), hrs


# ============================================================================ connections (all harnesses)
def host_of(url):
    m = re.match(r'\w+://([^/:]+)', url or '')
    return m.group(1).lower() if m else None


def conn_key(host):
    return re.sub(r'[^a-z0-9.-]', '_', (host or 'unknown').lower())


def read_json(p, comments=False):
    try:
        txt = open(p).read()
    except OSError:
        return {}
    if comments:                                    # jsonc: whole-line // comments and trailing commas
        txt = re.sub(r'^\s*//.*$', '', txt, flags=re.M)
        txt = re.sub(r',(\s*[}\]])', r'\1', txt)
    try:
        return json.loads(txt)
    except ValueError:
        return {}


def yaml_provider_hosts(p):
    """mcode config.yaml: provider name -> host. Only the section/name lines and baseURL values are looked at."""
    out, sect, name = {}, None, None
    try:
        lines = open(p).read().splitlines()
    except OSError:
        return out
    for l in lines:
        m = re.match(r'^(\S[^:]*):', l)
        if m:
            sect, name = m.group(1), None
            continue
        m = re.match(r'^  (\S[^:]*):\s*$', l)
        if m and sect in ('provider', 'custom_provider'):
            name = m.group(1)
            continue
        m = re.match(r'^\s+base_?url:\s*["\']?([^"\'\s]+)', l, re.I)
        if m and name:
            out[name] = host_of(m.group(1))
    return out


KNOWN_HOSTS = {'anthropic': ANTHROPIC, 'opencode': 'opencode.ai', 'openai': 'api.openai.com', 'minimax': 'api.minimax.io'}


def sqlite_rows(path, sql, args=()):
    import sqlite3
    if not os.path.exists(path):
        return []
    try:
        c = sqlite3.connect('file:%s?mode=ro' % path, uri=True, timeout=1)
        try:
            return c.execute(sql, args).fetchall()
        finally:
            c.close()
    except Exception:
        return []


# A record = one model response: (t_end, harness, conn, model, tokens, out_tokens, duration_s|None, cost_usd|None)
def recs_qwen(since):
    out = []
    st = read_json(os.path.join(HOME, '.qwen/settings.json'))
    auth = ((st.get('security') or {}).get('auth') or {}).get('selectedType')
    key = conn_key(host_of((st.get('model') or {}).get('baseUrl')) or ('qwen-oauth' if auth == 'qwen-oauth' else 'qwen'))
    m0 = time.strftime('%Y-%m', time.gmtime(since - 86400))
    for f in sorted(glob.glob(os.path.join(HOME, '.qwen/usage/token-usage-*.jsonl'))):
        if f[-13:-6] < m0:
            continue
        try:
            fh = open(f)
        except OSError:
            continue
        for line in fh:
            try:
                d = json.loads(line)
                t = iso_ts(d['timestamp'])
            except Exception:
                continue
            if t < since:
                continue
            o = d.get('outputTokens') or 0
            ms = d.get('apiDurationMs')
            out.append((t, 'qwen', key, d.get('model') or '?', (d.get('inputTokens') or 0) + o, o,
                        ms / 1000.0 if ms else None, None))
    return out


def recs_mcode(since):
    hosts = yaml_provider_hosts(os.path.join(HOME, '.minimax/config.yaml'))
    out = []
    for ts, model, i_, o_, cr, c in sqlite_rows(os.path.join(HOME, '.minimax/v2/sqlite/runtime-state.sqlite'),
            'select ts, model, input_tokens, output_tokens, cache_read_tokens, cost_usd from local_runtime_token_usage where ts >= ?',
            (int(since * 1000),)):
        prov, _, name = (model or '?').split(':', 1)[-1].partition('/')
        host = hosts.get(prov) or KNOWN_HOSTS.get(prov) or prov
        out.append((ts / 1000.0, 'mcode', conn_key(host), name or prov, (i_ or 0) + (o_ or 0) + (cr or 0), o_ or 0, None, c))
    return out


def recs_opencode(since):
    cfg = read_json(os.path.join(HOME, '.config/opencode/opencode.jsonc'), True) or read_json(os.path.join(HOME, '.config/opencode/opencode.json'), True)
    prov = cfg.get('provider') or {}
    out = []
    for (data,) in sqlite_rows(os.path.join(HOME, '.local/share/opencode/opencode.db'),
                               'select data from message where time_created >= ?', (int(since * 1000),)):
        try:
            d = json.loads(data)
        except ValueError:
            continue
        if d.get('role') != 'assistant':
            continue
        tk, tm = d.get('tokens') or {}, d.get('time') or {}
        o = tk.get('output') or 0
        tot = (tk.get('input') or 0) + o + ((tk.get('cache') or {}).get('read') or 0)
        if not tot or not tm.get('created'):
            continue
        p = d.get('providerID') or '?'
        host = host_of(((prov.get(p) or {}).get('options') or {}).get('baseURL')) or KNOWN_HOSTS.get(p) or p
        t1 = (tm.get('completed') or tm['created']) / 1000.0
        dur = t1 - tm['created'] / 1000.0 if tm.get('completed') else None
        out.append((t1, 'opencode', conn_key(host), d.get('modelID') or '?', tot, o, dur, d.get('cost')))
    return out


def recs_pi(since):
    prov = read_json(os.path.join(HOME, '.pi/agent/models.json')).get('providers') or {}
    out = []
    for f in glob.glob(os.path.join(HOME, '.pi/agent/sessions/**/*.jsonl'), recursive=True):
        try:
            if os.path.getmtime(f) < since:
                continue
            fh = open(f)
        except OSError:
            continue
        for line in fh:
            if '"usage"' not in line:
                continue
            try:
                d = json.loads(line)
                m = d.get('message') or {}
                u = m.get('usage')
                if m.get('role') != 'assistant' or not u:
                    continue
                t = iso_ts(d['timestamp'])
            except Exception:
                continue
            if t < since:
                continue
            p = m.get('provider') or '?'
            host = host_of((prov.get(p) or {}).get('baseUrl')) or KNOWN_HOSTS.get(p) or p
            dur = t - m['timestamp'] / 1000.0 if isinstance(m.get('timestamp'), (int, float)) else None
            o = u.get('output') or 0
            out.append((t, 'pi', conn_key(host), m.get('model') or '?', (u.get('input') or 0) + o + (u.get('cacheRead') or 0), o,
                        dur if dur and 0 < dur < 1800 else None, (u.get('cost') or {}).get('total')))
    return out


def recs_claude(msgs, acct=ANTHROPIC):
    """Records of one Claude account: its connection key is the account key; the harness label is `claude`
    (the default account) or the profile name (`claude-personal`)."""
    harness = 'claude' if acct == ANTHROPIC else acct[len(ANTHROPIC) + 1:]
    out = []
    for slot, c, key, i_, o_, cr_, cw_, *se in msgs.values():
        if len(se) < 2:
            continue
        out.append((se[1], harness, acct, key, i_ + o_ + cr_ + cw_, o_, se[1] - se[0], c))
    return out


def all_recs(since, claude_msgs):
    """claude_msgs: [(account key, its msgs)] -- every Claude account is its own connection."""
    R = [r for acct, msgs in claude_msgs for r in recs_claude(msgs, acct)]
    for fn in (recs_qwen, recs_mcode, recs_opencode, recs_pi):
        try:
            R += fn(since)
        except Exception:
            pass
    return [r for r in R if r[0] >= since]


def billing_of(key, R, cfg):
    o = (cfg.get(key) or {}).get('billing')
    if o in ('free', 'metered', 'limited'):
        return o
    if key == ACCT:                                  # this run's Claude account: its own limit history
        lim = last_limits()
        if lim and lim[1] > time.time() - 8 * 86400:
            return 'limited'
    return 'metered' if any((r[7] or 0) > 0 for r in R) else 'free'


def median(xs):
    xs = sorted(xs)
    n = len(xs)
    return (xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2.0) if n else None


def speed_fit(R, now):
    """Per-model median tokens/s and the pooled speed index per hour of the week (1 = the model's own median)."""
    sp = [(r[0], r[3], r[5] / r[6]) for r in R
          if r[6] and r[5] >= MIN_OUT and r[6] >= MIN_DUR and r[0] >= now - SPEED_DAYS * 86400]
    by = collections.defaultdict(list)
    for _, m, v in sp:
        by[m].append(v)
    base = {m: median(v) for m, v in by.items() if len(v) >= 5}
    s_sum, s_n = [0.0] * SLOTS, [0] * SLOTS
    for t, m, v in sp:
        if m in base:
            i = int(t) // SLOT % SLOTS
            s_sum[i] += min(max(v / base[m], 0.2), 5.0)
            s_n[i] += 1
    idx = [(s_sum[i] + SPEED_K) / (s_n[i] + SPEED_K) for i in range(SLOTS)]
    n = sum(s_n)
    days = len({int(t) // 86400 for t, m, _ in sp if m in base})
    status = 'fit' if n >= 300 and days >= 14 else ('prelim' if n >= 30 else '-')
    return base, idx, n, days, status, s_n


def write_conn_profiles(now, msgs):
    """Daily: one profile per connection (load matrix, speed matrix, load modes, model speeds). A run owns its
    Claude account (`msgs` are that account's) and, on the default account's run, every non-Claude connection."""
    os.makedirs(HSL_STATE, exist_ok=True)
    cfg = read_json(HSL_CFG) or read_json(HSL_CFG_OLD)
    R = all_recs(now - SPEED_DAYS * 86400, [(ACCT, msgs)])
    by = collections.defaultdict(list)
    for r in R:
        if r[1].startswith('claude') or ACCT == ANTHROPIC:
            by[r[2]].append(r)
    cur = int(now) // SLOT
    summary = {}
    for key, rs in by.items():
        bill = billing_of(key, rs, cfg)
        unit = 'usd' if bill == 'metered' else 'tok'
        cov0 = max(int(min(r[0] for r in rs)) // SLOT, cur - PROFILE_DAYS * 24)
        occ, tot = [0] * SLOTS, [0.0] * SLOTS
        for s_ in range(cov0, cur):
            occ[s_ % SLOTS] += 1
        for r in rs:
            sl = int(r[0]) // SLOT
            if cov0 <= sl < cur:
                tot[sl % SLOTS] += (r[7] or 0.0) * 10000 if unit == 'usd' else r[4]
        L = [int(round(tot[i] / occ[i])) if occ[i] else 0 for i in range(SLOTS)]
        ar, ahrs = active_rate([(r[0], (r[7] or 0.0) * 10000 if unit == 'usd' else r[4]) for r in rs], cov0, cur)
        base, idx, n, days, status, s_n = speed_fit(rs, now)
        if status == '-':
            idx = [1.0] * SLOTS
        modes = ''.join('.' if status == '-' or s_n[i] < SPEED_MIN_N else ('2' if x < BUSY else ('0' if x > LIGHT else '1')) for i, x in enumerate(idx))   # '.' = no data for that hour
        base_s = ' '.join('%s=%d' % (re.sub(r'\s', '_', m), round(v)) for m, v in sorted(base.items())) or '-'
        os.makedirs(os.path.join(HSL_STATE, key), exist_ok=True)
        p = os.path.join(HSL_STATE, key, 'conn')
        with open(p + '.tmp', 'w') as f:
            f.write('%d %s %.1f %s %d %s\n%s\n%s\n%s\n%s\n%s\n' % (
                now, bill, (cur - cov0) / 24.0, unit, n, '%d' % round(ar) if ar else '-', ' '.join(map(str, L)),
                ' '.join(str(int(round(x * 100))) for x in idx), modes, base_s, status))
        os.replace(p + '.tmp', p)
        summary[key] = {'billing': bill, 'unit': unit, 'records': len(rs), 'harnesses': sorted({r[1] for r in rs}),
                        'models': sorted({r[3] for r in rs}), 'coverage_days': round((cur - cov0) / 24.0, 1),
                        'avg_weekly_units': sum(L) / (10000.0 if unit == 'usd' else 1),
                        'units_per_active_hour': round(ar / (10000.0 if unit == 'usd' else 1), 2) if ar else None,
                        'active_hours': round(ahrs, 1),
                        'speed': {'status': status, 'samples': n, 'days': days,
                                  'median_tps_by_model': {m: round(v, 1) for m, v in base.items()},
                                  'index_min_max': [round(min(idx), 2), round(max(idx), 2)],
                                  'hours_busy_light': [modes.count('2'), modes.count('0')]}}
    path = os.path.join(HSL_STATE, 'connections.json')
    summary_all = dict(read_json(path).get('connections') or {}, **summary)        # other accounts' runs keep their entries
    json.dump({'updated': int(now), 'connections': summary_all}, open(path, 'w'), indent=1)
    return summary


# ---------------------------------------------------------------------------- collector (every ~5 min)
def rt_dir():
    d = os.environ.get('HSL_RT_COLLECT') or '/tmp/hsl-%d' % os.getuid()      # the override is for tests
    try:
        os.mkdir(d, 0o700)
    except FileExistsError:
        pass
    except OSError:
        d = None
    if not d or os.path.islink(d) or os.stat(d).st_uid != os.getuid():
        d = os.path.join(HSL_STATE, 'rt')
        os.makedirs(d, exist_ok=True)
    return d


def read_conn_profile(key):
    try:
        lines = open(os.path.join(HSL_STATE, key, 'conn')).read().split('\n')
        h = lines[0].split()
        L = [int(x) for x in lines[1].split()]
        base = dict(kv.split('=', 1) for kv in lines[4].split() if '=' in kv)
        ar = float(h[5]) if len(h) > 5 and h[5] != '-' else None
        return {'billing': h[1], 'unit': h[3], 'L': L if len(L) == SLOTS else None, 'ar': ar if ar and ar > 0 else None,
                'base': {k: float(v) for k, v in base.items()}}
    except Exception:
        return None


def atomic_write(p, text):
    with open(p + '.%d' % os.getpid(), 'w') as f:
        f.write(text)
    os.replace(p + '.%d' % os.getpid(), p)


def collect_account(acct, projects, since):
    """The last 26 h of one Claude account's messages (incremental; own state file, the default account's is the
    original collect-state.json)."""
    sp = os.path.join(HSL_STATE, 'collect-state.json' if acct == ANTHROPIC else 'collect-state.%s.json' % acct)
    st = read_json(sp)
    if st.get('v') != STATE_VERSION:
        st = {}
    st['v'] = STATE_VERSION
    st.setdefault('files', {}); st.setdefault('msgs', {})
    for f in glob.glob(projects + '/**/*.jsonl', recursive=True):     # Claude: every session, also the VS Code extension
        try:
            if os.path.getmtime(f) < since:
                continue
            if f not in st['files']:                                    # first sight: only the tail can be this recent
                sz = os.path.getsize(f)
                st['files'][f] = [sz, max(0, sz - 4 * 1048576), None]
            scan(f, st)
        except OSError:
            continue
    cut = int(since) // SLOT
    st['msgs'] = {k: v for k, v in st['msgs'].items() if v[0] >= cut}
    st['files'] = {k: v for k, v in st['files'].items() if os.path.exists(k) and os.path.getmtime(k) >= since - 86400}
    atomic_write(sp, json.dumps(st))
    return st['msgs']


def collect_main():
    now = time.time()
    os.makedirs(HSL_STATE, exist_ok=True)
    lock = open(os.path.join(HSL_STATE, 'collect.mutex'), 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    rt = rt_dir()
    atomic_write(os.path.join(rt, 'collect-last'), '%d\n' % now)
    since = now - 26 * 3600
    by_account = [(acct, collect_account(acct, os.path.join(cdir, 'projects'), since)) for acct, cdir in ACCOUNTS]
    R = all_recs(since, by_account)
    cmap, by = {}, collections.defaultdict(list)
    for r in sorted(R):
        by[r[2]].append(r)
        cmap[(r[1], r[3])] = r[2]
        cmap[(r[1], '-')] = r[2]                                        # the harness's most recent connection
    atomic_write(os.path.join(rt, 'conn-map'), ''.join('%s %s %s\n' % (h, re.sub(r'\s', '_', m), k) for (h, m), k in sorted(cmap.items())))
    h_now = int(now) // 3600
    lt = time.localtime(now)
    day0 = now - (lt.tm_hour * 3600 + lt.tm_min * 60 + lt.tm_sec)
    for key, rs in by.items():
        first = {}
        for r in rs:
            hh = int(r[0]) // 3600
            if hh not in first or r[0] < first[hh]:
                first[hh] = r[0]
        atomic_write(os.path.join(rt, 'act-' + key), ''.join('%d\n' % first[h] for h in sorted(first)))
        prof = read_conn_profile(key) or {'billing': 'free', 'unit': 'tok', 'L': None, 'ar': None, 'base': {}}
        usd = prof['unit'] == 'usd'
        units = lambda r: (r[7] or 0.0) * 10000 if usd else r[4]
        rel = '-'
        ar = prof.get('ar')                                             # my usual use per ACTIVE hour (idle hours excluded)
        if ar:
            got = exp = secs = 0.0
            for i in range(3):                                          # current hour and the two before it, active only
                hh = h_now - i
                if hh not in first:
                    continue
                st_ = max(first[hh], hh * 3600)
                e = now if i == 0 else (hh + 1) * 3600
                if e <= st_:
                    continue
                secs += e - st_
                exp += ar * (e - st_) / 3600.0
                got += sum(units(r) for r in rs if st_ <= r[0] <= e)
            K = 0.1 * ar                                                # pseudo-observation of 6 usual minutes (damps a short window)
            if secs >= 120:
                rel = '%d' % round((got + K) * 100 / (exp + K))
        rr = [min(max(r[5] / r[6] / prof['base'][r[3]], 0.2), 5.0) for r in rs
              if r[0] >= now - 900 and r[6] and r[5] >= MIN_OUT and r[6] >= MIN_DUR and prof['base'].get(r[3])]
        spd = '%d' % round(sum(rr) * 100 / len(rr)) if rr else '-'
        today = sum(units(r) for r in rs if r[0] >= day0)
        today_s = ('%.2f' % (today / 10000.0)) if usd else '%d' % today
        last = max(r[0] for r in rs)
        atomic_write(os.path.join(rt, 'rt-' + key), '%d %s %s %d %s %s %s %d\n' % (
            now, rel, spd, len(rr), today_s, prof['unit'], prof['billing'], last))


# ---- unit U: the limit as a weighted token count (Revision R1 of docs/analysis-model-a2.md, slice 4) ----
# Per message U = m_f * (alpha * p_read*read + p_in*input + p_w5*write_5m + p_w1*write_1h + p_out*output): p = the price table
# (Fable has no row: DEFAULT_PRICE, the Sonnet 5 row, is its base and m_fable carries the difference), alpha = the cache-read
# discount shared by all families, m_f = the family multiplier (Sonnet = 1). Fitted on the 5h limit (segments between observed
# steps, chained into blocks); the weekly scale k_wk = wk points / U over the weekly segments. Plain $ = alpha 1, every m 1.
UNIT_FAMILIES = ('opus', 'sonnet', 'haiku', 'fable')    # the family of a model: the first name it contains, anything else = sonnet
UNIT_REFERENCE = UNIT_FAMILIES.index('sonnet')          # m = 1 by definition
UNIT_FREE = tuple(f for f in range(len(UNIT_FAMILIES)) if f != UNIT_REFERENCE)
UNIT_HIGH_EFFORT = ('high', 'xhigh', 'max')             # effort diagnostic: these against medium-or-lower (an unknown '-' included)
UNIT_FEATURES = len(UNIT_FAMILIES) * 2 * 2              # per bucket: family x effort (high, other) x (cache read $, other $)
UNIT_FIT_DAYS = 42              # the fit window, anchored at the last history row (decision 7a)
UNIT_BLOCK_POINTS = {'5h': 10.0, 'wk': 5.0}             # segments are chained into blocks of at least this many points
UNIT_PRIOR_SD = 0.5             # ridge prior: alpha ~ N(1, sd), log m_f ~ N(0, sd)
UNIT_BOOTSTRAPS = 200           # day-block bootstrap draws of the CIs (seeded: the same data give the same numbers)
UNIT_SEED = 1
UNIT_GATE_CI = 0.10             # a multiplier applies only if its CI excludes 1 by more than this ...
UNIT_GATE_LOO = 0.03            # ... and it lowers the leave-one-day-out error by at least this share
UNIT_ACCEPT_LOO = 0.05          # U is used only while its LOO error is this share below plain $ (and alpha's CI lies below 1)
UNIT_MIN_DAYS, UNIT_MIN_BLOCKS = 5, 20                  # less 5h data than this: no fit, plain $
UNIT_KWK_DAYS = 14              # k_wk: the weekly segments of the last this many days ...
UNIT_KWK_MIN_POINTS = 50.0      # ... with at least this many wk points, else the previous scale is kept
UNIT_RHO_MIN_POINTS = 20.0      # rho needs this many wk points of common segments
LIMIT_CAP = 10000               # x100: a limit at 100 % cannot rise: a segment that ends there is dropped
KNOWN_OUTSIDE = os.path.join(ANTH_DIR, 'known-outside.json')   # the owner's list of known outside-use windows (optional, never written)


@dataclasses.dataclass(frozen=True)
class Unit:
    """The weights of U: `alpha` and one multiplier per UNIT_FAMILIES entry; `name` '$' = plain price-table cost, 'U' = fitted."""
    alpha: float = 1.0
    multipliers: tuple = (1.0,) * len(UNIT_FAMILIES)
    name: str = '$'


PLAIN_USD = Unit()


@dataclasses.dataclass(frozen=True)
class KnownWindow:
    """A known outside-use window [start, end) in epoch seconds with the owner's reason (KNOWN_OUTSIDE)."""
    start: int
    end: int
    reason: str


@dataclasses.dataclass(frozen=True)
class Segment:
    """From one observed step of a limit to a later one: [start, end] epoch seconds, `points` = the rise in whole % (exact)."""
    start: int
    end: int
    points: float


@dataclasses.dataclass(frozen=True)
class Block:
    """Chained segments of one limit: UTC `day` of the start, limit `points`, `features` = UNIT_FEATURES $ sums over the span."""
    start: int
    end: int
    day: int
    points: float
    features: tuple


@dataclasses.dataclass
class FitStats:
    """Sufficient statistics of the weighted (1/y) least squares over blocks: count, sum y, b = sum x, G = sum x x' / y
    (x = per family cache read $ then other $), so a fit, a held-out error and a bootstrap draw never revisit the blocks."""
    n: int
    y: float
    b: list
    gram: list


@dataclasses.dataclass
class UnitFit:
    """The fit of U on the 5h blocks. `unit` = what the profile uses (the fitted U when accepted, else PLAIN_USD)."""
    unit: Unit
    accepted: bool
    reason: str
    alpha: float | None = None
    alpha_ci: tuple | None = None
    multipliers: dict = dataclasses.field(default_factory=dict)    # family -> {value, ci, applied, used}
    k_5h: float | None = None
    loo_u: float | None = None
    loo_usd: float | None = None
    blocks: int = 0
    days: int = 0
    points: float = 0.0
    window: tuple | None = None


@dataclasses.dataclass
class UnitScale:
    """The weekly scale k_wk (% of the weekly limit per U; None under UNIT_KWK_MIN_POINTS) and rho (5h points per wk point)."""
    k_wk: float | None
    wk_points: float
    u: float
    segments: int
    days: int
    rho: float | None
    rho_points: tuple


def family_index(model):
    """The UNIT_FAMILIES index of a model name (Fable, Opus, Haiku by name; anything else counts as Sonnet)."""
    m = model or ''
    return next((i for i, f in enumerate(UNIT_FAMILIES) if f in m and i != UNIT_REFERENCE), UNIT_REFERENCE)


def token_parts(model, tokens):
    """(family index, cache read $, every other type $) of `tokens` = [input, output, cache_read, cache_write_5m, cache_write_1h]
    at the price table (price_for)."""
    p = price_for(model)
    read = tokens[2] * p[2] / 1e6
    other = (tokens[0] * p[0] + tokens[1] * p[1] + tokens[3] * p[3] + tokens[4] * p[4]) / 1e6
    return family_index(model), read, other


def unit_coefficients(unit):
    """The 8 weights of U on the per-family (cache read $, other $) sums: m_f * alpha, m_f."""
    return [c for m in unit.multipliers for c in (m * unit.alpha, m)]


def fold_effort(features):
    """UNIT_FEATURES sums -> 8: per family (cache read $, other $) over both effort groups."""
    return [features[(f * 2) * 2 + k] + features[(f * 2 + 1) * 2 + k] for f in range(len(UNIT_FAMILIES)) for k in (0, 1)]


def unit_of(features, unit):
    """U of UNIT_FEATURES sums."""
    return sum(c * x for c, x in zip(unit_coefficients(unit), fold_effort(features)))


def effort_units(features, unit):
    """(U at high effort, U at medium-or-lower effort) of UNIT_FEATURES sums."""
    c = unit_coefficients(unit)
    return tuple(sum(c[f * 2 + k] * features[(f * 2 + e) * 2 + k] for f in range(len(UNIT_FAMILIES)) for k in (0, 1)) for e in (0, 1))


def message_u(record, unit):
    """U of one message record of the analyzer state (scan: [slot, cost, model, input, output, cache_read, cache_write, ..., w1 at 9]).
    Plain $ is the record's own cost, so the $ fallback reproduces the price-table profile exactly."""
    if unit == PLAIN_USD:
        return record[1]
    w1 = record[9] if len(record) > 9 else 0
    f, read, other = token_parts(record[2], [record[3], record[4], record[5], record[6] - w1, w1])
    return unit.multipliers[f] * (unit.alpha * read + other)


def token_axis_paths():
    """The token axes of this account: this machine's TOKENS and the imported TOKENS@<host> (their use counts as mine)."""
    return [TOKENS] + sorted(glob.glob(TOKENS + '@*'))


def unit_buckets(paths):
    """{5-min bucket index: UNIT_FEATURES $ sums} from the token axes `paths` (model and token type kept, unlike the frozen cost)."""
    buckets = {}
    for path in paths:
        for r in read_tokens(path):
            f, read, other = token_parts(r[1], r[5])
            v = buckets.setdefault(r[0] // TOK_BUCKET, [0.0] * UNIT_FEATURES)
            i = (f * 2 + (0 if r[2] in UNIT_HIGH_EFFORT else 1)) * 2
            v[i] += read; v[i + 1] += other
    return buckets


def span_features(buckets, t1, t2):
    """UNIT_FEATURES sums over [t1, t2]: each bucket weighted by its overlap with the span."""
    out = [0.0] * UNIT_FEATURES
    for b in range(t1 // TOK_BUCKET, (t2 - 1) // TOK_BUCKET + 1):
        v = buckets.get(b)
        ov = min(t2, (b + 1) * TOK_BUCKET) - max(t1, b * TOK_BUCKET)
        if v is not None and ov > 0:
            fr = ov / TOK_BUCKET
            for i, x in enumerate(v):
                out[i] += x * fr
    return out


def read_known_outside(path=None):
    """The owner's known outside-use windows: KNOWN_OUTSIDE = {"windows": [{"start": "2026-11-12T04:00:00Z", "end": "...",
    "reason": "..."}]} (UTC, ISO 8601). A missing file = none; an entry that does not parse is skipped (said on stderr)."""
    path = path or KNOWN_OUTSIDE
    try:
        with open(path) as f:
            data = json.load(f)
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:
        print('%s not read: %s' % (path, e), file=sys.stderr)
        return []
    out = []
    for entry in (data.get('windows') if isinstance(data, dict) else None) or []:
        try:
            start, end = int(iso_ts(entry['start'])), int(iso_ts(entry['end']))
            if end <= start:
                raise ValueError('end %r is not after start %r' % (entry['end'], entry['start']))
            out.append(KnownWindow(start, end, str(entry.get('reason') or '')))
        except (KeyError, TypeError, ValueError, AttributeError) as e:
            print('%s: entry %r skipped: %s' % (path, entry, e), file=sys.stderr)
    return out


def known_hours(windows):
    """The epoch hours (epoch // 3600) that overlap the known windows."""
    return {h for w in windows for h in range(w.start // 3600, (w.end - 1) // 3600 + 1)}


def limit_segments(rows, limit, excluded=(), until=None, since=None):
    """Chains of Segment of one limit ('wk' / '5h') from the history rows (read_history_rows, flags set). A segment runs from one
    observed step (a rise between two consecutive rows of one window) to the next; a chain is a run of segments end to start.
    The chain breaks at: a stale row, a sampling gap > BURN_MAX_GAP, a change of the window (wk: another or unknown wk_reset;
    5h: same_five_window - both 5h resets known and equal), a drop (a credited reset), an unknown 5h level. A segment is dropped
    (and the chain breaks) when it ends at the cap (LIMIT_CAP), overlaps an `excluded` (start, end) span, ends after `until`
    (the end of the token axis) or starts before `since`."""
    level = (lambda r: r.wk) if limit == 'wk' else (lambda r: r.five)
    same = (lambda a, b: a.wk_reset is not None and a.wk_reset == b.wk_reset) if limit == 'wk' else same_five_window
    chains, chain, start = [], [], None

    def cut():
        nonlocal chain
        if chain:
            chains.append(chain)
        chain = []

    for a, b in zip(rows, rows[1:]):
        if (a.stale or b.stale or level(a) is None or level(b) is None or not 0 < b.t - a.t <= BURN_MAX_GAP
                or not same(a, b) or level(b) < level(a)):
            start = None
            cut()
            continue
        if level(b) == level(a):
            continue
        if start is not None:
            seg = Segment(start.t, b.t, (level(b) - level(start)) / 100.0)
            if (level(b) >= LIMIT_CAP or (until is not None and seg.end > until) or (since is not None and seg.start < since)
                    or any(seg.start < e and s < seg.end for s, e in excluded)):
                cut()
                start = None if level(b) >= LIMIT_CAP else b
                continue
            chain.append(seg)
        start = b
    cut()
    return chains


def feature_chains(chains, buckets):
    """The chains with the UNIT_FEATURES sums of every segment: [(Segment, features)]; a segment without any token (another
    machine, or no token data) is dropped and splits its chain."""
    out = []
    for chain in chains:
        part = []
        for seg in chain:
            x = span_features(buckets, seg.start, seg.end)
            if sum(x) <= 0:
                if part:
                    out.append(part)
                part = []
                continue
            part.append((seg, x))
        if part:
            out.append(part)
    return out


def segment_blocks(chains, min_points):
    """Blocks of at least `min_points` from feature_chains: consecutive segments of a chain are summed until the block holds
    min_points; a shorter tail joins the chain's previous block; a chain with fewer points in all gives no block."""
    blocks = []
    for chain in chains:
        mine, cur = [], None
        for seg, x in chain:
            cur = [seg.start, seg.end, seg.points, list(x)] if cur is None else [cur[0], seg.end, cur[2] + seg.points, [a + b for a, b in zip(cur[3], x)]]
            if cur[2] >= min_points:
                mine.append(cur)
                cur = None
        if cur is not None and mine:
            last = mine[-1]
            mine[-1] = [last[0], cur[1], last[2] + cur[2], [a + b for a, b in zip(last[3], cur[3])]]
        blocks += [Block(s, e, s // 86400, p, tuple(x)) for s, e, p, x in mine]
    return blocks


def fit_stats(blocks):
    """{day: FitStats} of the blocks (x = fold_effort of the features)."""
    out = {}
    for blk in blocks:
        x = fold_effort(blk.features)
        s = out.setdefault(blk.day, FitStats(0, 0.0, [0.0] * len(x), [[0.0] * len(x) for _ in x]))
        s.n += 1; s.y += blk.points
        for i, xi in enumerate(x):
            s.b[i] += xi
            for j, xj in enumerate(x):
                s.gram[i][j] += xi * xj / blk.points
    return out


def stats_sum(day_stats, counts):
    """FitStats of the days counted `counts` times ({day: times})."""
    any_stats = next(iter(day_stats.values()))
    size = len(any_stats.b)
    out = FitStats(0, 0.0, [0.0] * size, [[0.0] * size for _ in range(size)])
    for day, times in counts.items():
        s = day_stats.get(day)
        if s is None or not times:
            continue
        out.n += s.n * times; out.y += s.y * times
        for i in range(size):
            out.b[i] += s.b[i] * times
            row, src = out.gram[i], s.gram[i]
            for j in range(size):
                row[j] += src[j] * times
    return out


def weighted_error(stats, c):
    """sum over the blocks of (y - x.c)^2 / y: the weighted squared error of the weights c."""
    gc = [sum(g * cj for g, cj in zip(row, c)) for row in stats.gram]
    return stats.y - 2 * sum(bi * ci for bi, ci in zip(stats.b, c)) + sum(ci * gi for ci, gi in zip(c, gc))


def usd_fit(stats):
    """The one scale on plain $ (y = k * $, weight 1/y) -> the 8 weights k, ..., k (no cost: all 0)."""
    den = sum(map(sum, stats.gram))
    return [sum(stats.b) / den if den > 0 else 0.0] * len(stats.b)


def unit_theta_weights(theta, free):
    """The weights c (8) and dc/dtheta (8 x P) of theta = (log k, alpha, log m of the `free` families)."""
    k, alpha = math.exp(theta[0]), theta[1]
    m = [1.0] * len(UNIT_FAMILIES)
    for j, f in enumerate(free):
        m[f] = math.exp(theta[2 + j])
    c, jac = [], []
    for f in range(len(UNIT_FAMILIES)):
        cr, co = k * m[f] * alpha, k * m[f]
        c += [cr, co]
        jac.append([cr, k * m[f]] + [cr if g == f else 0.0 for g in free])
        jac.append([co, 0.0] + [co if g == f else 0.0 for g in free])
    return c, jac


def unit_solve(stats, free):
    """The MAP fit of U on the stats: weighted least squares (weight 1/y) plus the ridge prior alpha ~ N(1, UNIT_PRIOR_SD),
    log m_f ~ N(0, UNIT_PRIOR_SD) for the `free` families (others m = 1), alpha >= 0. The noise scale of the data term is the
    residual variance per unit weight: first of the plain-$ fit, then of the U fit itself (a second pass), so a misfit of $ does
    not inflate the prior. -> (k, alpha, [m per family])."""
    k0 = usd_fit(stats)[0]
    if k0 <= 0:
        return 0.0, 1.0, [1.0] * len(UNIT_FAMILIES)
    s2 = max(weighted_error(stats, usd_fit(stats)) / max(stats.n - 1, 1), 1e-12)
    theta = [math.log(k0), 1.0] + [0.0] * len(free)
    for _ in range(2):
        theta = unit_map(stats, free, s2, theta)
        s2 = max(weighted_error(stats, unit_theta_weights(theta, free)[0]) / max(stats.n - len(theta), 1), 1e-12)
    k = math.exp(theta[0])
    m = [1.0] * len(UNIT_FAMILIES)
    for j, f in enumerate(free):
        m[f] = math.exp(theta[2 + j])
    return k, theta[1], m


def unit_map(stats, free, s2, theta):
    """Levenberg-Marquardt from `theta` = (log k, alpha, log m of `free`) on weighted_error / s2 + the ridge prior; alpha is
    kept >= 0. -> the final theta."""
    sd2 = UNIT_PRIOR_SD ** 2

    def objective(theta):
        c, _ = unit_theta_weights(theta, free)
        return weighted_error(stats, c) / s2 + (theta[1] - 1) ** 2 / sd2 + sum(t * t for t in theta[2:]) / sd2

    value, lam, size = objective(theta), 1e-3, len(theta)
    for _ in range(200):
        c, jac = unit_theta_weights(theta, free)
        resid = [sum(g * cj for g, cj in zip(row, c)) - bi for row, bi in zip(stats.gram, stats.b)]     # G c - b
        grad = [2 * sum(jac[i][p] * resid[i] for i in range(len(c))) / s2 for p in range(size)]
        gj = [[sum(stats.gram[i][j] * jac[j][p] for j in range(len(c))) for p in range(size)] for i in range(len(c))]
        hess = [[2 * sum(jac[i][p] * gj[i][q] for i in range(len(c))) / s2 for q in range(size)] for p in range(size)]
        grad[1] += 2 * (theta[1] - 1) / sd2; hess[1][1] += 2 / sd2
        for p in range(2, size):
            grad[p] += 2 * theta[p] / sd2; hess[p][p] += 2 / sd2
        improved = False
        while lam < 1e12:
            step = solve([[hess[p][q] + (lam * (hess[p][p] + 1e-12) if p == q else 0.0) for q in range(size)] for p in range(size)],
                         [-g for g in grad])
            if step is None:
                lam *= 10
                continue
            trial = [t + s for t, s in zip(theta, step)]
            trial[1] = max(trial[1], 0.0)
            new = objective(trial)
            if new < value:
                improved, done = True, value - new < 1e-10 * (1 + value)
                theta, value, lam = trial, new, max(lam / 3, 1e-9)
                break
            lam *= 4
        if not improved or done:
            break
    return theta


def unit_weights(fit):
    """The 8 weights k * m_f * alpha, k * m_f of a unit_solve result."""
    k, alpha, m = fit
    return [c for mf in m for c in (k * mf * alpha, k * mf)]


def leave_one_day_out(day_stats, weights_of):
    """sqrt(mean over the blocks of (y - pred)^2 / y) where every day is predicted by `weights_of(stats of the other days)`."""
    err = n = 0.0
    for day in day_stats:
        train = stats_sum(day_stats, {d: 1 for d in day_stats if d != day})
        err += weighted_error(day_stats[day], weights_of(train)); n += day_stats[day].n
    return math.sqrt(max(err, 0.0) / n) if n else None


def day_bootstrap(day_stats, fit_of, rnd):
    """UNIT_BOOTSTRAPS draws of `fit_of(stats)` over whole days drawn with replacement."""
    days = sorted(day_stats)
    return [fit_of(stats_sum(day_stats, collections.Counter(rnd.choice(days) for _ in days))) for _ in range(UNIT_BOOTSTRAPS)]


def ci90(values):
    """(5th, 95th percentile) of the values (as burn_ci), None when there are none."""
    vals = sorted(values)
    return (vals[int(.05 * len(vals))], vals[min(int(.95 * len(vals)), len(vals) - 1)]) if vals else None


def unit_blocks(rows, buckets, known):
    """The 5h blocks of the fit window (UNIT_FIT_DAYS before the last history row), the known windows skipped. -> (blocks,
    (window start, end))."""
    end = rows[-1].t if rows else 0
    since = end - UNIT_FIT_DAYS * 86400
    until = (max(buckets) + 1) * TOK_BUCKET if buckets else None
    chains = limit_segments(rows, '5h', [(w.start, w.end) for w in known], until, since)
    return segment_blocks(feature_chains(chains, buckets), UNIT_BLOCK_POINTS['5h']), (since, end)


def unit_fit(blocks, window=None):
    """Revision R1: fit U on the 5h blocks, gate the multipliers and run the acceptance test -> UnitFit. Multipliers: all free
    families fitted with the prior; one applies only if its bootstrap CI excludes 1 by > UNIT_GATE_CI and dropping it raises
    the LOO error by >= UNIT_GATE_LOO. Accepted when the LOO error of U is >= UNIT_ACCEPT_LOO below one scale on plain $ and
    alpha's CI lies below 1; otherwise the unit is plain $ (alpha 1, m 1)."""
    day_stats = fit_stats(blocks)
    base = UnitFit(PLAIN_USD, False, '', blocks=len(blocks), days=len(day_stats), points=round(sum(b.points for b in blocks), 1),
                   window=window)
    if len(day_stats) < UNIT_MIN_DAYS or len(blocks) < UNIT_MIN_BLOCKS:
        base.reason = 'too little 5h data: %d blocks over %d days (need %d over %d)' % (len(blocks), len(day_stats), UNIT_MIN_BLOCKS, UNIT_MIN_DAYS)
        return base
    loo = {}

    def loo_of(free):
        if free not in loo:
            loo[free] = leave_one_day_out(day_stats, lambda s: unit_weights(unit_solve(s, free)))
        return loo[free]

    full = unit_solve(stats_sum(day_stats, {d: 1 for d in day_stats}), UNIT_FREE)
    draws = day_bootstrap(day_stats, lambda s: unit_solve(s, UNIT_FREE), random.Random(UNIT_SEED))
    m_ci = {f: ci90([d[2][f] for d in draws]) for f in UNIT_FREE}
    passing = tuple(f for f in UNIT_FREE if m_ci[f][0] > 1 + UNIT_GATE_CI or m_ci[f][1] < 1 - UNIT_GATE_CI)
    free = tuple(f for f in passing if loo_of(passing) <= (1 - UNIT_GATE_LOO) * loo_of(tuple(g for g in passing if g != f)))
    final = unit_solve(stats_sum(day_stats, {d: 1 for d in day_stats}), free)
    alpha_ci = ci90([d[1] for d in day_bootstrap(day_stats, lambda s: unit_solve(s, free), random.Random(UNIT_SEED + 1))])
    loo_u, loo_usd = loo_of(free), leave_one_day_out(day_stats, usd_fit)
    reasons = []
    if not (loo_u is not None and loo_usd and loo_u <= (1 - UNIT_ACCEPT_LOO) * loo_usd):
        reasons.append('LOO of U %s is not %d %% below plain $ %s' % (hyp_round(loo_u), UNIT_ACCEPT_LOO * 100, hyp_round(loo_usd)))
    if not alpha_ci[1] < 1:
        reasons.append("alpha's CI %.2f..%.2f does not lie below 1" % alpha_ci)
    accepted = not reasons
    multipliers = {UNIT_FAMILIES[f]: {'value': round(full[2][f], 3), 'ci': [round(x, 3) for x in m_ci[f]],     # every family free
                                      'applied': f in free, 'used': round(final[2][f], 3) if accepted and f in free else 1.0}   # the gated fit
                   for f in UNIT_FREE}
    unit = Unit(final[1], tuple(final[2]), 'U') if accepted else PLAIN_USD
    return dataclasses.replace(base, unit=unit, accepted=accepted, reason='accepted' if accepted else '; '.join(reasons),
                               alpha=final[1], alpha_ci=alpha_ci, multipliers=multipliers, k_5h=final[0], loo_u=loo_u, loo_usd=loo_usd)


def five_points_in(rows, times, seg):
    """The 5h points used during a weekly segment: the 5h steps of its rows (a 5h rollover counts the new window's level);
    None when a row lacks the 5h level or reset, or sits at the cap."""
    span = rows[bisect.bisect_left(times, seg.start):bisect.bisect_right(times, seg.end)]
    if len(span) < 2 or any(r.five is None or not r.five_reset or r.five >= LIMIT_CAP for r in span):
        return None
    points = sum((q.five - p.five) if same_five_window(p, q) else q.five for p, q in zip(span, span[1:]))
    return points / 100.0 if points >= 0 else None


def unit_scale(rows, buckets, unit, excluded):
    """k_wk = wk points / U over the weekly segments of the last UNIT_KWK_DAYS days (None under UNIT_KWK_MIN_POINTS) and rho =
    5h points / wk points over the weekly segments of the fit window whose 5h data are complete; `excluded` = (start, end) spans
    of outside use. Anchored at the last history row, like the fit. -> UnitScale."""
    end = rows[-1].t if rows else 0
    until = (max(buckets) + 1) * TOK_BUCKET if buckets else None
    chains = feature_chains(limit_segments(rows, 'wk', excluded, until, end - UNIT_FIT_DAYS * 86400), buckets)
    times = [r.t for r in rows]
    points = u = five = wk = 0.0
    n, days = 0, set()
    for chain in chains:
        for seg, x in chain:
            if seg.start >= end - UNIT_KWK_DAYS * 86400:
                points += seg.points; u += unit_of(x, unit); n += 1; days.add(seg.start // 86400)
            got = five_points_in(rows, times, seg)
            if got is not None:
                five += got; wk += seg.points
    k_wk = points / u if points >= UNIT_KWK_MIN_POINTS and u > 0 else None
    return UnitScale(k_wk, round(points, 1), u, n, len(days), five / wk if wk >= UNIT_RHO_MIN_POINTS else None, (round(five, 1), round(wk, 1)))


def effort_diagnostic(blocks, unit):
    """R1 decision 4a (diagnostic only): 5h points per U at high effort over medium-or-lower, y = a * U_high + b * U_other
    (weight 1/y, a, b >= 0), the ratio a / b with a day-block bootstrap CI and the high share of U; None when a group has no U."""
    pairs = [(blk, effort_units(blk.features, unit)) for blk in blocks]
    if not pairs or not all(sum(p[1][e] for p in pairs) > 0 for e in (0, 1)):
        return None
    day_stats = {}
    for blk, x in pairs:
        s = day_stats.setdefault(blk.day, FitStats(0, 0.0, [0.0, 0.0], [[0.0, 0.0], [0.0, 0.0]]))
        s.n += 1; s.y += blk.points
        for i in (0, 1):
            s.b[i] += x[i]
            for j in (0, 1):
                s.gram[i][j] += x[i] * x[j] / blk.points

    def ratio(stats):
        c = solve([row[:] for row in stats.gram], stats.b[:])
        if c is None or min(c) < 0:
            single = [[stats.b[0] / stats.gram[0][0] if stats.gram[0][0] > 0 else 0.0, 0.0],
                      [0.0, stats.b[1] / stats.gram[1][1] if stats.gram[1][1] > 0 else 0.0]]
            c = min(single, key=lambda w: weighted_error(stats, w))
        return c[0] / c[1] if c[1] > 0 else None

    value = ratio(stats_sum(day_stats, {d: 1 for d in day_stats}))
    draws = [r for r in day_bootstrap(day_stats, ratio, random.Random(UNIT_SEED + 2)) if r is not None]
    share = sum(p[1][0] for p in pairs) / sum(p[1][0] + p[1][1] for p in pairs)
    return {'ratio': value, 'ci': ci90(draws), 'high_share': share, 'blocks': len(pairs)}


def unit_json(fit, scale):
    """The `unit` block of profile.json."""
    r = lambda v, d=4: None if v is None else round(v, d)
    return {'used': fit.unit.name, 'accepted': fit.accepted, 'reason': fit.reason,
            'alpha': {'value': r(fit.alpha, 3), 'ci': [round(x, 3) for x in fit.alpha_ci] if fit.alpha_ci else None, 'used': fit.unit.alpha},
            'reference': UNIT_FAMILIES[UNIT_REFERENCE], 'multipliers': fit.multipliers,
            'prices': 'price table; fable has no row: DEFAULT_PRICE (the sonnet-5 row) is its base, m_fable carries the difference',
            'k_5h': r(fit.k_5h, 5), 'rho': r(scale.rho, 3) if scale else None,
            'rho_points (5h, wk)': list(scale.rho_points) if scale else None,
            'k_wk': r(scale.k_wk, 6) if scale else None, 'k_wk_points': scale.wk_points if scale else None,
            'k_wk_segments': scale.segments if scale else None, 'k_wk_days': UNIT_KWK_DAYS,
            'loo_u': r(fit.loo_u), 'loo_usd': r(fit.loo_usd), 'fit_days': fit.days, 'blocks': fit.blocks, 'block_points': fit.points,
            'fit_window_days': UNIT_FIT_DAYS, 'bootstraps': UNIT_BOOTSTRAPS, 'seed': UNIT_SEED}


def unit_from_profile(path=None):
    """The accepted unit of profile.json (`unit.used` == 'U'), else PLAIN_USD (no profile, $ fallback, an old profile)."""
    try:
        with open(path or OUT + '.json') as f:
            u = json.load(f).get('unit') or {}
        if u.get('used') != 'U':
            return PLAIN_USD
        m = [1.0] * len(UNIT_FAMILIES)
        for name, d in (u.get('multipliers') or {}).items():
            m[UNIT_FAMILIES.index(name)] = float(d.get('used', 1.0))
        return Unit(float(u['alpha']['used']), tuple(m), 'U')
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return PLAIN_USD


def flagged_spans(path=None):
    """(start, end) spans of the outside-use hours flagged in profile.json (`outside_use_hours`)."""
    try:
        with open(path or OUT + '.json') as f:
            flags = (json.load(f).get('outside_use') or {}).get('flagged_hours_utc (excess 5h points)') or {}
    except (OSError, ValueError, AttributeError):
        return []
    return [(h * 3600, (h + 1) * 3600) for h in sorted(outside_use_hours(flags))]


def unit_lines(fit, scale, effort):
    """The unit-fit section and the effort diagnostic of --burn."""
    f2 = lambda v: '-' if v is None else '%.2f' % v
    ci = lambda c: '-' if not c else '%.2f..%.2f' % tuple(c)
    lines = ['', '== unit U (R1): 5h blocks of >= %g points over the last %d days of history: %d blocks, %.1f points, %d days' % (
        UNIT_BLOCK_POINTS['5h'], UNIT_FIT_DAYS, fit.blocks, fit.points, fit.days)]
    if fit.alpha is None:
        lines.append(' not fitted: %s -> plain $ (alpha 1, every m 1)' % fit.reason)
    else:
        lines.append(' alpha (cache read vs the price table) %s  90%% CI %s' % (f2(fit.alpha), ci(fit.alpha_ci)))
        lines.append(' multipliers vs %s, every family free (gate: CI beyond 1 +/- %g and LOO -%d %%): %s' % (
            UNIT_FAMILIES[UNIT_REFERENCE], UNIT_GATE_CI, UNIT_GATE_LOO * 100, '  '.join(
                '%s %s (%s) %s' % (name, f2(d['value']), ci(d['ci']), 'applied: %s' % f2(d['used']) if d['applied'] and fit.accepted else
                                   'passes, U not accepted' if d['applied'] else 'stays 1') for name, d in fit.multipliers.items())))
        lines.append(' LOO error (5h points, weight 1/y): U %s vs plain $ %s -> %s' % (f2(fit.loo_u), f2(fit.loo_usd),
                     'accepted' if fit.accepted else 'NOT accepted (%s): plain $' % fit.reason))
    if scale is not None:
        lines.append(' rho (5h points per wk point over common segments) %s from %.1f / %.1f points' % (
            f2(scale.rho), scale.rho_points[0], scale.rho_points[1]))
        lines.append(' k_wk %s %% of the weekly limit per %s over the last %d days (%.1f wk points, %d segments, %d days%s)' % (
            '%.4f' % scale.k_wk if scale.k_wk else '-', fit.unit.name, UNIT_KWK_DAYS, scale.wk_points, scale.segments, scale.days,
            '' if scale.k_wk else '; under %g points: the daily run keeps the previous scale' % UNIT_KWK_MIN_POINTS))
    lines.append('')
    if effort is None:
        lines.append('== effort diagnostic (not part of the unit): not evaluated, a group (high / medium-or-lower) has no %s' % fit.unit.name)
    else:
        lines.append('== effort diagnostic (not part of the unit): 5h points per %s at high effort over medium-or-lower %s  90%% CI %s'
                     ' (%d blocks, high = %.0f %% of %s)' % (fit.unit.name, f2(effort['ratio']), ci(effort['ci']), effort['blocks'],
                                                         effort['high_share'] * 100, fit.unit.name))
    return lines


def unit_report():
    """--burn, the unit section: the fit of U, rho, k_wk and the effort diagnostic, computed now from the raw axes (read-only)."""
    rows, buckets, known = read_history_rows(), unit_buckets(token_axis_paths()), read_known_outside()
    if not rows or not buckets:
        return
    blocks, window = unit_blocks(rows, buckets, known)
    fit = unit_fit(blocks, window)
    scale = unit_scale(rows, buckets, fit.unit, [(w.start, w.end) for w in known] + flagged_spans())
    print('\n'.join(unit_lines(fit, scale, effort_diagnostic(blocks, fit.unit))))


DOW = 'Mon Tue Wed Thu Fri Sat Sun'.split()
BURN_MAX_GAP = 5400             # a history interval longer than this (s) is not a pair of --burn
BURN_BOOTSTRAPS = 300           # bootstrap draws (whole days) of the CI of a --burn group
BURN_CELL_MIN_POINTS = 3.0      # --burn-table: a weekday x UTC-block cell with fewer limit points shows `·`
BURN_CELL_MIN_USD = 40.0        # ... or with less cost than this ($, weighted by the price table)
BURN_BLOCK_HOURS = 3            # the UTC hour block of --burn
BURN_TABLE_BLOCK_HOURS = 2      # the UTC hour block (a row) of --burn-table
BURN_TABLE_UNKNOWN_WIDTH = 120  # --burn-table: the width assumed when none is known (a pipe): narrower than one table, so it splits
BURN_TABLE_CELL = 14            # width of a --burn-table cell: `x.xx (l.l\u2013h.h)`
BURN_RANGE_Z = 1.645            # --burn-table: the 90 % range = index x (1 -/+ Z / sqrt(limit points))
BURN_CI_MIN_DAYS, BURN_CI_MIN_DAYS_WEEKDAY = 4, 14       # days needed for a CI of a mode / hour block group, of a weekday group


@dataclasses.dataclass
class BurnData:
    """The pairs of --burn: rows = (day, hour of day, candidate window id, limit, d%, cost), the days they cover, the history span,
    skipped outside-use hours, the cost unit ('$' price table, 'U' the accepted unit of R1)."""
    rows: list
    days: list
    first: int
    last: int
    flagged: int
    unit: str = '$'


@dataclasses.dataclass
class BurnGroup:
    """One group of a --burn table: cost ($), limit points, index (None = no cost), 90 % bootstrap CI (low, high) or None."""
    cost: float
    points: float
    index: float | None
    ci: tuple | None


@dataclasses.dataclass
class BurnLimit:
    """--burn for one limit: total points / cost, %/$ rate and the groups: title -> {group key -> BurnGroup}."""
    limit: str
    points: float
    cost: float
    rate: float
    groups: dict


# --burn groups: (title, key of a row, label of a key)
BURN_GROUPS = (('candidate window (the ids of hypothesis.json; idx vs the average, not vs the control)', lambda r: r[2], lambda k: k),
               ('UTC hour block', lambda r: r[1] // BURN_BLOCK_HOURS * BURN_BLOCK_HOURS, lambda k: '%02d-%02d' % (k, k + BURN_BLOCK_HOURS)),
               ('weekday', lambda r: (r[0] + 3) % 7, lambda k: DOW[k]),
               ('day', lambda r: r[0], lambda k: '%s %s' % (datetime.date.fromtimestamp(k * 86400).isoformat(), DOW[(k + 3) % 7])))


def burn_data():
    """The pairs of --burn and --burn-table, read-only (burn_pairs; the profile's mode line is not read), in the unit the daily run
    accepted (unit_from_profile: U, else plain $). -> BurnData, None without a usable interval."""
    return burn_pairs(unit_from_profile())


def outside_use_hours(flags):
    """The epoch hours (epoch // 3600) of the profile's `flagged_hours_utc` keys ('YYYY-MM-DD HH', UTC, as analyze_account
    writes them); a key in any other form is skipped."""
    hours = set()
    for key in flags:
        try:
            hours.add(calendar.timegm(time.strptime(str(key), '%Y-%m-%d %H')) // 3600)
        except ValueError:
            continue
    return hours


def burn_pairs(unit=None):
    """The pairs of --burn and --burn-table, read-only, from the two raw axes (HISTORY + the token axes of token_axis_paths:
    TOKENS and the imported TOKENS@<host>, as the unit fit; the hypotheses use the step-to-step segments instead, hyp_data): every interval
    between consecutive samples of ONE weekly window (<= BURN_MAX_GAP) is spread over its hours by the cost spent in them; the
    window column of a row is the registered window that holds its hour (hyp_window_of). The cost is plain $ (the price table),
    or U of `unit` (R1) when it is given and not plain $. Hours flagged as outside use in profile.json and hours of the known
    windows (read_known_outside) are skipped. Changes no state. -> BurnData, None without a usable interval."""
    unit = unit or PLAIN_USD
    B = collections.defaultdict(float)
    for r in (r for path in token_axis_paths() for r in read_tokens(path)):     # the same axes as the unit fit (+ imports)
        if unit == PLAIN_USD:
            B[r[0] // TOK_BUCKET] += sum(x * y for x, y in zip(r[5], price_for(r[1]))) / 1e6
        else:
            f, read, other = token_parts(r[1], r[5])
            B[r[0] // TOK_BUCKET] += unit.multipliers[f] * (unit.alpha * read + other)
    H = [r for r in read_history_rows() if r.wk_reset is not None]
    S = [(r.t, r.wk, r.five, r.wk_reset, r.stale) for r in H]
    flagged = set()
    try:                                                          # hours of outside use (another machine) are not my cost
        with open(OUT + '.json') as f:
            o = json.load(f).get('outside_use') or {}
        flagged = outside_use_hours(o.get('flagged_hours_utc (excess 5h points)') or {})
    except Exception:
        pass
    flagged |= known_hours(read_known_outside())
    rows = []                                                     # (day, hour of day, window id, limit, d%, $)
    for i, ((t1, w1, f1, r1, s1), (t2, w2, f2, r2, s2)) in enumerate(zip(S, S[1:])):
        if s1 or s2 or not 0 < t2 - t1 <= BURN_MAX_GAP or w2 < w1 or r1 != r2:      # a stale row (dip / pending drop): no pair across it
            continue
        if not same_five_window(H[i], H[i + 1]):                 # a 5h rollover (or unknown 5h reset): no 5h step
            f1 = f2 = None
        parts = {}
        for b in range(t1 // TOK_BUCKET, (t2 - 1) // TOK_BUCKET + 1):
            ov = min(t2, (b + 1) * TOK_BUCKET) - max(t1, b * TOK_BUCKET)
            if ov > 0 and b in B:
                h = b * TOK_BUCKET // 3600
                parts[h] = parts.get(h, 0.0) + B[b] * ov / TOK_BUCKET
        tot = sum(parts.values())
        if tot <= 0 or any(h in flagged for h in parts):
            continue
        for lim, d in (('wk', w2 - w1), ('5h', (f2 - f1) if f1 is not None and f2 is not None and f2 >= f1 else None)):
            if d is not None:
                for h, c in parts.items():
                    rows.append((h // 24, h % 24, hyp_window_of(h // 24, h % 24), lim, d / 100.0 * c / tot, c))
    if not rows:
        return None
    return BurnData(rows, sorted({r[0] for r in rows}), S[0][0], S[-1][0], len(flagged), unit.name)


def burn_header(data):
    """The first line of --burn: the span of the history in UTC, the days and the skipped outside-use hours."""
    utc = lambda t: datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime('%m-%d %H:%M')
    return 'history %s -> %s UTC, %d days; outside-use hours skipped: %d' % (utc(data.first), utc(data.last), len(data.days), data.flagged)


def burn_index(points, cost, rate):
    """The index of a group: its limit points per $ over the rate of all rows (1.00 = the average); cost > 0."""
    return (points / cost) / rate


def burn_ci(data, rows, key, group, rnd):
    """90 % bootstrap CI (low, high) of the index of `group` (key(row) == group) over whole days; None when too few draws."""
    vals = []
    for _ in range(BURN_BOOTSTRAPS):
        cnt = collections.Counter(rnd.choice(data.days) for _ in data.days)
        ty = sum(r[4] * cnt[r[0]] for r in rows); tc = sum(r[5] * cnt[r[0]] for r in rows)
        gy = sum(r[4] * cnt[r[0]] for r in rows if key(r) == group); gc = sum(r[5] * cnt[r[0]] for r in rows if key(r) == group)
        if gc > 0 and tc > 0 and ty > 0:
            vals.append((gy / gc) / (ty / tc))
    vals.sort()
    return (vals[int(.05 * len(vals))], vals[int(.95 * len(vals))]) if len(vals) > 20 else None


def burn_limit(data, limit, rnd):
    """The groups of --burn for one limit ('wk' / '5h') -> BurnLimit, None when the limit has no cost or no rise. `rnd` is
    consumed in the order candidate window, hour block, weekday (groups in file order, keys sorted), so a shared Random gives the same CIs
    to every caller that walks the limits in the same order."""
    rows = [r for r in data.rows if r[3] == limit]
    y0, c0 = sum(r[4] for r in rows), sum(r[5] for r in rows)
    if c0 <= 0 or y0 <= 0:
        return None
    k0 = y0 / c0
    groups = {}
    for title, key, _ in BURN_GROUPS:
        sums = collections.defaultdict(lambda: [0.0, 0.0])
        for r in rows:
            g = sums[key(r)]; g[0] += r[4]; g[1] += r[5]
        found = {}
        for gk in sorted(sums):
            y, c = sums[gk]
            with_ci = (title not in ('day', 'weekday') and len(data.days) >= BURN_CI_MIN_DAYS and c > 0
                       or title == 'weekday' and len(data.days) >= BURN_CI_MIN_DAYS_WEEKDAY and c > 0)
            found[gk] = BurnGroup(c, y, burn_index(y, c, k0) if c > 0 else None, burn_ci(data, rows, key, gk, rnd) if with_ci else None)
        groups[title] = found
    return BurnLimit(limit, y0, c0, k0, groups)


def burn_report():
    """--burn: does the burn rate (limit % per $) differ by candidate window / hour / weekday / day? Read-only, from the two raw axes
    (burn_data). Index 1.00 = the average. The limit has whole-% resolution (1% of the week ~ $10), so a group needs a few
    $100 before its index means anything; the CI is a bootstrap over whole days."""
    data = burn_data()
    if data is None:
        print('no usable intervals yet (need history samples of the same weekly window plus token buckets)')
        return
    print(burn_header(data))
    if len(data.days) < 14:
        print('NOTE: %d days - under 14; read the groups below as a hint, not a result' % len(data.days))
    if data.unit != '$':
        print('cost unit: %s (the unit the daily run accepted, profile.json `unit`; plain $ while it is not accepted)' % data.unit)
    rnd = random.Random(1)
    cur = '$' if data.unit == '$' else data.unit + ' '
    width = max(len('2026-11-05 Thu'), *(len(window_id) for window_id, _ in HYP_WINDOWS))   # the label column: a day, a window id
    for lim in ('wk', '5h'):
        st = burn_limit(data, lim, rnd)
        if st is None:
            continue
        print('\n== %s limit: %.1f points over %s%.0f -> %.3f %%/%s (1%% ~ %s%.0f)' % (lim, st.points, cur, st.cost, st.rate, data.unit, cur, 1 / st.rate))
        for title, _, name in BURN_GROUPS:
            print(' ' + title)
            for gk, g in st.groups[title].items():
                ci = '  90%% CI %.2f..%.2f' % g.ci if g.ci else ''
                print('  %-*s %s%6.0f  %5.1f pts  idx %s%s' % (width, name(gk), cur.strip(), g.cost, g.points, '%.2f' % g.index if g.index is not None else '-', ci))
    got = hypothesis_now()
    if got is not None:                                           # the candidate windows against the control, as hypothesis.json
        print('\n== candidate windows against the control (the gate of hypothesis.json, Revision R1; %s)' % hyp_header(got[1]))
        print('\n'.join(hypothesis_lines(got[0])))


BURN_TABLE_DOT = '\u00b7'      # a half-cell with too little data


def local_offset_text(gmtoff):
    """The local zone's offset from UTC as the table names it: `UTC+3`, `UTC-4`, `UTC+5:30`, `UTC+0`."""
    sign, minutes = ('+' if gmtoff >= 0 else '-'), abs(gmtoff) // 60
    return 'UTC%s%d%s' % (sign, minutes // 60, ':%02d' % (minutes % 60) if minutes % 60 else '')


def burn_range(index, points):
    """The approximate 90 % interval (low, high) of a group's index from the Poisson count of its limit points only:
    index x (1 -/+ BURN_RANGE_Z / sqrt(points)), the low end not below 0; the one method of the whole table, margins included.
    Within a stretch of similar use it is conservative (about 2x the measured per-point noise of the limit), but it is blind to
    the day-to-day variation of the mix, which it does not model."""
    spread = BURN_RANGE_Z / math.sqrt(points)
    return max(0.0, index * (1 - spread)), index * (1 + spread)


def burn_cell_text(points, cost, total_points, total_cost):
    """One half-cell (one limit) of the table: `x.xx (lo-hi)` (en dash), the index two decimals, the range one decimal; the dot alone
    when the group has < BURN_CELL_MIN_POINTS limit points or < BURN_CELL_MIN_USD of cost (or the limit has no rise at all).
    Fits BURN_TABLE_CELL characters: an index above 9.99 is `>9.99` without a range, a bound of 10 or more is `10+`."""
    if total_points <= 0 or total_cost <= 0 or points < BURN_CELL_MIN_POINTS or cost < BURN_CELL_MIN_USD:
        return BURN_TABLE_DOT
    index = burn_index(points, cost, total_points / total_cost)
    if round(index, 2) > 9.99:
        return '>9.99'
    bound = lambda v: '10+' if round(v, 1) >= 10 else '%.1f' % v
    low, high = burn_range(index, points)
    return '%4.2f (%s\u2013%s)' % (index, bound(low), bound(high))


def burn_table_cells(data, limit, gmtoff=0):
    """For one limit: the text (burn_cell_text) of every weekday x block cell, of every row (block, all weekdays), column
    (weekday, all blocks) and of the whole span -> {(weekday or None, block start hour or None): text}. Weekday and block are
    in the LOCAL time of `gmtoff` seconds (a part of an hour is floored: UTC+5:30 counts as UTC+5)."""
    rows = [r for r in data.rows if r[3] == limit]
    y0, c0 = sum(r[4] for r in rows), sum(r[5] for r in rows)
    sums = collections.defaultdict(lambda: [0.0, 0.0])
    for r in rows:
        local_hour = r[0] * 24 + r[1] + gmtoff // 3600                           # hours since the epoch, local clock
        weekday, block = (local_hour // 24 + 3) % 7, local_hour % 24 // BURN_TABLE_BLOCK_HOURS * BURN_TABLE_BLOCK_HOURS
        for key in ((weekday, block), (weekday, None), (None, block), (None, None)):
            sums[key][0] += r[4]; sums[key][1] += r[5]
    return {key: burn_cell_text(y, c, y0, c0) for key, (y, c) in sums.items()}


def burn_table_width(argv):
    """The width the table may take: `--width N`, else $COLUMNS, else the terminal of stdout, else BURN_TABLE_UNKNOWN_WIDTH
    (a pipe has no width: the split layout is the safe one)."""
    if '--width' in argv:
        try:
            return int(argv[argv.index('--width') + 1])
        except (IndexError, ValueError):
            raise SystemExit('--width needs a number of columns')
    try:
        return int(os.environ['COLUMNS'])
    except (KeyError, ValueError):
        pass
    return shutil.get_terminal_size((BURN_TABLE_UNKNOWN_WIDTH, 24)).columns if sys.stdout.isatty() else BURN_TABLE_UNKNOWN_WIDTH


def burn_table_lines(data, gmtoff, width=None):
    """The lines of the table, drawn with box borders: the 2-hour block rows (local time) x the weekday columns (local days), every row two lines
    high (the weekly-limit cell, then the 5h-limit cell), a rule between all rows, a double rule above the `all` row; the `all`
    column and row come last. When one table is wider than `width`, it is split into two stacked tables (Mon-Thu, then Fri-Sun
    and `all`), each with its own hour labels; `width` None = never split."""
    wk, five = burn_table_cells(data, 'wk', gmtoff), burn_table_cells(data, '5h', gmtoff)
    names = list(DOW) + ['all']
    columns = list(range(8))                                                     # Mon..Sun, all (the key weekday: 0..6, 7 = None)
    full_width = (5 + 3) + (len(columns)) * (BURN_TABLE_CELL + 3) + 1
    parts = [columns] if width is None or full_width <= width else [columns[:4], columns[4:]]
    lines = []
    for part in parts:
        if lines:
            lines.append('')
        lines += burn_table_part(data, gmtoff, wk, five, [(names[i], i if i < 7 else None) for i in part])
    return lines


def burn_table_part(data, gmtoff, wk, five, columns):
    """One boxed table of burn_table_lines for the given (header, weekday or None) columns."""
    widths = [5] + [BURN_TABLE_CELL] * len(columns)
    border = lambda left, middle, right, bar='\u2500': left + middle.join(bar * (w + 2) for w in widths) + right
    row = lambda cells: '\u2502' + '\u2502'.join(' %-*s ' % (w, c) for w, c in zip(widths, cells)) + '\u2502'
    lines = [border('\u250c', '\u252c', '\u2510'), row(['local'] + [name for name, _ in columns])]
    for block in list(range(0, 24, BURN_TABLE_BLOCK_HOURS)) + [None]:
        lines.append(border('\u255e', '\u256a', '\u2561', '\u2550') if block is None else border('\u251c', '\u253c', '\u2524'))
        if block is None:
            label = 'all'
        else:
            label = '%02d-%02d' % (block, (block + BURN_TABLE_BLOCK_HOURS) % 24)
        keys = [(weekday, block) for _, weekday in columns]
        lines.append(row([label] + [wk.get(k, BURN_TABLE_DOT) for k in keys]))
        lines.append(row([''] + [five.get(k, BURN_TABLE_DOT) for k in keys]))
    lines.append(border('\u2514', '\u2534', '\u2518'))
    return lines


def burn_table(gmtoff=None, width=None):
    """--burn-table: ONE table of the limit burn speed, weekday columns x 2-hour LOCAL-time block rows (weekdays local too), every cell two lines (the weekly
    limit, then the 5h limit) `index (range)`, with an `all` row and column (read-only; same pairs and index as --burn,
    burn_data / burn_index; the range is burn_range, not the bootstrap). `gmtoff` = the local offset in seconds (default: now)."""
    gmtoff = time.localtime().tm_gmtoff if gmtoff is None else gmtoff
    data = burn_data()
    if data is None:
        print('no usable intervals yet (need history samples of the same weekly window plus token buckets)')
        return
    in_u = data.unit != '$'
    print('burn index by local weekday and 2-hour local block; local = %s%s' % (local_offset_text(gmtoff), '; unit U' if in_u else ''))
    print('\n'.join(burn_table_lines(data, gmtoff, width)))
    iso = lambda t: datetime.datetime.fromtimestamp(t, datetime.timezone(datetime.timedelta(seconds=gmtoff))).strftime('%Y-%m-%d')
    total = {lim: (sum(r[4] for r in data.rows if r[3] == lim), sum(r[5] for r in data.rows if r[3] == lim)) for lim in ('wk', '5h')}
    print('\nCell: line 1 = weekly limit, line 2 = 5-hour limit, each `index (range)`; idx 1.00 = the average burn per %s.' % (
        'U (the accepted unit of profile.json)' if in_u else 'weighted $'))
    print('%s = too little data (< %g limit points or < %s%g in the group, per limit).' % (BURN_TABLE_DOT, BURN_CELL_MIN_POINTS, 'U ' if in_u else '$', BURN_CELL_MIN_USD))
    print('range = an approximate 90 %% interval from the count of limit points only (index x (1 +/- %g / sqrt(points)));' % BURN_RANGE_Z)
    print('within a stretch of similar use it is conservative (about 2x the measured per-point noise), but it ignores day-to-day')
    print('variation of the mix, which can be larger; neighbouring cells overlap: read `all` first.')
    print('span %s .. %s local, %d days, wk %.1f pts, 5h %.1f pts, %s%.0f' % (
        iso(data.first), iso(data.last), len(data.days), total['wk'][0], total['5h'][0], 'U ' if in_u else '$', total['wk'][1] or total['5h'][1]))
    print('Single cells hold few points (about 5 each) and are noisy.')


# ---- hypotheses: is a time-of-day window measurably faster / slower than the weekday control? (docs/analysis-model-a2.md,
# Revision R1 slice 5: the index on the 5h limit in the accepted unit, the R1 gate, promotion into the profile; slice 6: the
# weekend null, the hysteresis of the daily runs, the profile renormalisation) ----
HYPOTHESIS = os.path.join(ANTH_DIR, 'hypothesis.json')   # per account, rewritten by the daily run (atomic), runtime data (git-ignored)
HYP_VERSION = 2                 # v2 = R1: 5h, the unit, the R1 gate; read back only for the hysteresis state, any other version is ignored
HYP_LIMIT = '5h'                # the index and the gate (R1: 5h is the primary measurement, 6x the resolution of wk)
HYP_ALONGSIDE = 'wk'            # computed alongside: shown, must not contradict the 5h direction, not a gate item
HYP_REGISTERED = '2026-11-27'   # the day the seed candidates and the gate below were accepted
HYP_MIN_DAYS = 10               # gate (R1): days with data in EACH compared group
HYP_MIN_WEEKENDS = 3            # ... weekends with data in the window (only for a window that holds weekend days)
HYP_MAX_HALF_WIDTH = 0.10       # ... the half-width of the 90 % day-block CI at most this
HYP_BAND = 0.15                 # ... and the CI entirely outside 1 +/- this (inside it entirely = flat)
HYP_PLACEMENTS = 500            # ... permutation placements (weekday windows: block placement; the weekend: whole-day relabelling)
HYP_PERM_P_MAX = 0.05           # ... two-sided permutation p that passes
HYP_BOOTSTRAPS = 1000           # day-block bootstrap draws of the CI
HYP_MODE_ECO, HYP_MODE_PEAK = 1 - HYP_BAND, 1 + HYP_BAND   # measured index below / above: eco / peak
HYP_WEEKDAYS = (0, 1, 2, 3, 4)  # Mon = 0 (UTC)
HYP_QUANTITY_ITEMS = ('days_inside', 'days_control', 'weekends')    # data to collect; the rest are tests
HYP_DEMOTE_AFTER = 3            # a promoted window is demoted after this many daily runs in a row whose gate fails (or at once
                                # when its index is inside 1 +/- HYP_BAND); a passing run resets the count (owner, 2026-11-27)
HYP_NOT_PROMOTED = {'promoted_since': None, 'mode': None, 'fail_streak': 0}   # the hysteresis state of a window not promoted


@dataclasses.dataclass(frozen=True)
class HypWindow:
    """A set of UTC hours: the weekdays (0 = Mon .. 6 = Sun) x the [start, end) hour ranges."""
    days: tuple
    hours: tuple


@dataclasses.dataclass(frozen=True)
class HypSpec:
    """A registered candidate. `published_label` is what the provider calls the window (a name to test, never a result);
    `expect` follows from it (peak -> fast, eco -> slow). A changed window is a NEW id (its counters restart)."""
    id: str
    published_label: str
    expect: str
    window: HypWindow
    registered: str


@dataclasses.dataclass
class HypData:
    """The input of the hypothesis evaluation: per limit (HYP_LIMIT, HYP_ALONGSIDE) {(epoch day, UTC hour): [limit points,
    cost]} from the step-to-step segments (hyp_segment_cells), and the unit the cost is in."""
    cells: dict
    unit: Unit


@dataclasses.dataclass(frozen=True)
class Promotion:
    """A promoted window: the candidate id, its UTC window, the measured 5h index and the mode its sign names."""
    id: str
    window: HypWindow
    index: float
    mode: str


HYP_CONTROL = ('wkday-normal', HypWindow(HYP_WEEKDAYS, ((8, 13), (19, 24))))     # the weekday hours the published schedule calls normal
HYP_SEEDS = (HypSpec('pub-wkday-13-19', 'peak', 'fast', HypWindow(HYP_WEEKDAYS, ((13, 19),)), HYP_REGISTERED),
             HypSpec('pub-weekend', 'eco', 'slow', HypWindow((5, 6), ((0, 24),)), HYP_REGISTERED),
             HypSpec('pub-wkday-00-08', 'eco', 'slow', HypWindow(HYP_WEEKDAYS, ((0, 8),)), HYP_REGISTERED))
HYP_WINDOWS = tuple((spec.id, spec.window) for spec in HYP_SEEDS) + (HYP_CONTROL,)   # the registered windows, the control last
HYP_NO_WINDOW = '-'             # an hour no registered window holds (the seeds and the control cover the whole week)


def hyp_window_of(day, hour):
    """The id of the first registered window (HYP_WINDOWS: a seed candidate, then the control) that holds the (epoch day, UTC
    hour); HYP_NO_WINDOW when none does. The key of the --burn window group and of the `*_by_window` sums of profile.json."""
    return next((window_id for window_id, window in HYP_WINDOWS if hyp_inside(window, day, hour)), HYP_NO_WINDOW)


def hyp_gate():
    """The gate constants as stored in hypothesis.json."""
    return {'limit': HYP_LIMIT, 'days_each_group': HYP_MIN_DAYS, 'weekends': HYP_MIN_WEEKENDS, 'ci_level': 0.9,
            'ci_half_width_max': HYP_MAX_HALF_WIDTH, 'ci_band': HYP_BAND,
            'halves': 'both halves beyond the band, on the side of the CI', 'perm_placements': HYP_PLACEMENTS,
            'perm_p_max': HYP_PERM_P_MAX,
            'perm_null': {'weekday window': 'the window block placed at random within the window + control hours of each day; '
                                            'statistic = the block against the rest of those hours',
                          'weekend window': 'whole-day relabelling: the window / control day labels reassigned at random among '
                                            'the days in the data, the number of window days kept; statistic = window days against '
                                            'control days on the hours of the day both groups hold (the control hours)'},
            'bootstraps': HYP_BOOTSTRAPS,
            'wk': 'computed alongside: shown; a wk CI entirely on the other side of 1 holds the promotion (candidate); not a gate item',
            'promotion': 'every gate item passes and wk does not contradict',
            'demotion': 'at once when the index is inside 1 +/- the band (or unknown), or when the gate fails on %d daily runs in a '
                        'row (counted once per UTC day); a passing run resets the count' % HYP_DEMOTE_AFTER,
            'demote_after_runs': HYP_DEMOTE_AFTER}


def hyp_segment_cells(rows, buckets, unit, limit, excluded=()):
    """{(epoch day, UTC hour): [limit points, cost]} of one limit from its step-to-step segments (limit_segments: a stale row,
    a gap, a reset, a cap or an `excluded` (start, end) span drops a segment; the segments end at the end of the token axis):
    the points of a segment are spread over the hours it spans in proportion to the cost of its 5-min buckets, the cost in
    the unit `unit` (unit_of: U, or plain $ for PLAIN_USD). A segment without cost is dropped."""
    until = (max(buckets) + 1) * TOK_BUCKET if buckets else None
    cost = {b: unit_of(v, unit) for b, v in buckets.items()}
    cells = collections.defaultdict(lambda: [0.0, 0.0])
    for chain in limit_segments(rows, limit, excluded, until):
        for seg in chain:
            parts = {}
            for b in range(seg.start // TOK_BUCKET, (seg.end - 1) // TOK_BUCKET + 1):
                overlap = min(seg.end, (b + 1) * TOK_BUCKET) - max(seg.start, b * TOK_BUCKET)
                if overlap > 0 and cost.get(b):
                    hour = b * TOK_BUCKET // 3600
                    parts[hour] = parts.get(hour, 0.0) + cost[b] * overlap / TOK_BUCKET
            total = sum(parts.values())
            if total <= 0:
                continue
            for hour, c in parts.items():
                cell = cells[(hour // 24, hour % 24)]
                cell[0] += seg.points * c / total; cell[1] += c
    return cells


def hyp_data(rows, buckets, unit, excluded=()):
    """HypData of the history rows (read_history_rows) and the unit buckets (unit_buckets) in `unit` (the accepted U, else
    PLAIN_USD), the `excluded` (start, end) spans of outside use left out."""
    return HypData({limit: hyp_segment_cells(rows, buckets, unit, limit, excluded) for limit in (HYP_LIMIT, HYP_ALONGSIDE)}, unit)


def hyp_inside(window, day, hour):
    """Is the (epoch day, UTC hour) inside the window?"""
    return (day + 3) % 7 in window.days and any(a <= hour < b for a, b in window.hours)


def hyp_by_day(cells, window):
    """{day: [points, cost]} of the cells inside the window."""
    out = collections.defaultdict(lambda: [0.0, 0.0])
    for (day, hour), (points, cost) in cells.items():
        if hyp_inside(window, day, hour):
            out[day][0] += points; out[day][1] += cost
    return out


def hyp_days(cells):
    """The sorted days of the cells that have cost (the units of the day-block bootstrap)."""
    return sorted({day for (day, _), (_, cost) in cells.items() if cost > 0})


def hyp_stats(by_day):
    """The size of a compared group: {cost, points, days, weekends} (days = days with cost; a weekend = a calendar week with a
    Sat/Sun that has cost)."""
    paid = {day: (points, cost) for day, (points, cost) in by_day.items() if cost > 0}
    return {'cost': round(sum(c for _, c in paid.values()), 1), 'points': round(sum(p for p, _ in paid.values()), 1), 'days': len(paid),
            'weekends': len({(day + 3) // 7 for day in paid if (day + 3) % 7 >= 5})}


def hyp_index(inside, control, weight):
    """The burn index of the inside group against the control group (limit points per cost over points per cost), over the days
    counted `weight` times each (a Counter); None when a group has no cost or the control no rise."""
    iy = ic = oy = oc = 0.0
    for day, times in weight.items():
        y, c = inside.get(day, (0.0, 0.0))
        iy += y * times; ic += c * times
        y, c = control.get(day, (0.0, 0.0))
        oy += y * times; oc += c * times
    return (iy / ic) / (oy / oc) if ic > 0 and oc > 0 and oy > 0 else None


def hyp_ci(inside, control, days, rnd):
    """90 % bootstrap CI (low, high) of hyp_index over whole days (as burn_ci); None when too few draws."""
    vals = []
    for _ in range(HYP_BOOTSTRAPS):
        index = hyp_index(inside, control, collections.Counter(rnd.choice(days) for _ in days)) if days else None
        if index is not None:
            vals.append(index)
    vals.sort()
    return (vals[int(.05 * len(vals))], vals[int(.95 * len(vals))]) if len(vals) > 20 else None


def hyp_halves(inside, control, days):
    """The index of the first and of the second half of the days (two numbers, None where a half has no data)."""
    mid = len(days) // 2
    return [hyp_index(inside, control, collections.Counter(half)) for half in (days[:mid], days[mid:])]


def hyp_side(index):
    """+1 beyond the band above, -1 beyond the band below, 0 inside it or unknown."""
    return 0 if index is None else (index > HYP_MODE_PEAK) - (index < HYP_MODE_ECO)


def hyp_ci_side(ci):
    """+1 when the whole CI lies above the band, -1 when it lies below, 0 when it touches the band or is unknown."""
    return 0 if ci is None else (ci[0] > HYP_MODE_PEAK) - (ci[1] < HYP_MODE_ECO)


def hyp_half_width(ci):
    """Half the width of a CI, None without one."""
    return None if ci is None else (ci[1] - ci[0]) / 2


def hyp_perm(cells, window, rnd):
    """The permutation test of the window against the control: hyp_perm_block for a window on the control's days (the weekday
    windows), hyp_perm_days for a window with days the control does not hold (the weekend). {evaluated, p, n, null, ...}."""
    if all(day in HYP_CONTROL[1].days for day in window.days):
        return hyp_perm_block(cells, window, rnd)
    return hyp_perm_days(cells, window, rnd)


def hyp_perm_p(observed, ratios):
    """Two-sided permutation p of an observed ratio among the ratios of the placements (None = a placement with no ratio), in
    log index: (1 + placements at least as far from 1) / (1 + placements)."""
    spread = lambda r: abs(math.log(max(r, 1e-9)))
    stats = [spread(r) for r in ratios if r is not None]
    extreme = sum(1 for x in stats if x >= spread(observed))
    return round((1 + extreme) / (1 + len(stats)), 4), len(stats)


def hyp_perm_block(cells, window, rnd):
    """Day-block permutation of a weekday window against the control. The hours of a day that the index compares are the
    window's and the control's (HYP_CONTROL), in hour order; on every weekday of the window a block of the window's length is
    placed at a random start among them (circular, an independent draw per day), HYP_PLACEMENTS times; the statistic is the
    block's points per cost over those of the rest of these hours, so the observed value is the index itself (on these days).
    {evaluated, p (two-sided, in log index), n, null: 'block'}."""
    in_window = lambda hour: any(a <= hour < b for a, b in window.hours)
    hours = [h for h in range(24) if in_window(h) or any(a <= h < b for a, b in HYP_CONTROL[1].hours)]
    length = sum(1 for h in hours if in_window(h))
    per_day = {}
    for (day, hour), (points, cost) in cells.items():
        if (day + 3) % 7 in window.days and hour in hours:
            ys, cs = per_day.setdefault(day, ([0.0] * len(hours), [0.0] * len(hours)))
            ys[hours.index(hour)] += points; cs[hours.index(hour)] += cost
    ty, tc = sum(sum(ys) for ys, _ in per_day.values()), sum(sum(cs) for _, cs in per_day.values())
    ratio = lambda iy, ic: (iy / ic) / ((ty - iy) / (tc - ic)) if ic > 1e-9 and tc - ic > 1e-9 and ty - iy > 1e-9 else None
    positions = [i for i, h in enumerate(hours) if in_window(h)]
    observed = ratio(sum(ys[i] for ys, _ in per_day.values() for i in positions), sum(cs[i] for _, cs in per_day.values() for i in positions))
    if observed is None:
        return {'evaluated': False, 'reason': 'no cost inside the window or in the control'}
    ratios = []
    for _ in range(HYP_PLACEMENTS):
        iy = ic = 0.0
        for ys, cs in per_day.values():
            start = rnd.randrange(len(hours))
            for k in range(length):
                iy += ys[(start + k) % len(hours)]; ic += cs[(start + k) % len(hours)]
        ratios.append(ratio(iy, ic))
    p, n = hyp_perm_p(observed, ratios)
    return {'evaluated': True, 'p': p, 'n': n, 'null': 'block'}


def hyp_hour_ranges(hours):
    """Sorted hours of the day as [start, end) ranges: [8, 9, 10, 19] -> [[8, 11], [19, 20]]."""
    ranges = []
    for h in sorted(hours):
        if ranges and ranges[-1][1] == h:
            ranges[-1][1] = h + 1
        else:
            ranges.append([h, h + 1])
    return ranges


def hyp_perm_days(cells, window, rnd):
    """Whole-day relabelling of a window whose days the control does not hold (the weekend; owner decision 2026-11-27). The
    days in the data are the days of the window and of the control with cost on the SHARED hours = the hours of the day that
    both the window and the control hold (the weekend window 00-24 against the control 08-13 + 19-24 UTC: the control's hours).
    HYP_PLACEMENTS times the window labels are given to a random set of these days of the same size as the real one; the
    statistic is the points per cost of the days labelled window over those of the rest, both on the shared hours only, so a
    relabelled day brings the same hours into either group and the null tests the day label, not the mix of hours (on its
    other hours a weekday holds the other candidate windows). The observed statistic is that ratio on the real labels (the
    window's index restricted to the shared hours, `observed`). {evaluated, p (two-sided, in log index), n, null: 'days',
    hours ([start, end) ranges of the shared hours), observed}."""
    control = HYP_CONTROL[1]
    shared = [h for h in range(24) if any(a <= h < b for a, b in window.hours) and any(a <= h < b for a, b in control.hours)]
    per_day = collections.defaultdict(lambda: [0.0, 0.0])
    for (day, hour), (points, cost) in cells.items():
        weekday = (day + 3) % 7
        if hour in shared and (weekday in window.days or weekday in control.days):
            per_day[day][0] += points; per_day[day][1] += cost
    days = sorted(day for day, (_, cost) in per_day.items() if cost > 0)
    labelled = [day for day in days if (day + 3) % 7 in window.days]
    if not shared or not labelled or len(labelled) == len(days):
        return {'evaluated': False, 'reason': 'no %s day with cost on the hours the window shares with the control' % (
            'window' if not labelled else 'control')}
    ty, tc = sum(per_day[d][0] for d in days), sum(per_day[d][1] for d in days)

    def ratio(group):
        iy, ic = sum(per_day[d][0] for d in group), sum(per_day[d][1] for d in group)
        return (iy / ic) / ((ty - iy) / (tc - ic)) if ic > 1e-9 and tc - ic > 1e-9 and ty - iy > 1e-9 else None

    observed = ratio(labelled)
    if observed is None:
        return {'evaluated': False, 'reason': 'no rise of the limit on the control days of the shared hours'}
    p, n = hyp_perm_p(observed, [ratio(rnd.sample(days, len(labelled))) for _ in range(HYP_PLACEMENTS)])
    return {'evaluated': True, 'p': p, 'n': n, 'null': 'days', 'hours': hyp_hour_ranges(shared), 'observed': hyp_round(observed)}


def hyp_counters(spec, inside, control, index, ci, halves, perm):
    """have / need (`max` for an upper bound) and `ok` of every gate item of R1: the data to collect (HYP_QUANTITY_ITEMS) and
    the tests (1 = passed). The CI counts as outside the band only when the index lies on the same side."""
    side = hyp_ci_side(ci)
    side = side if side and hyp_side(index) == side else 0
    weekend = any(day >= 5 for day in spec.window.days)
    need = lambda have, want: {'have': have, 'need': want, 'ok': have >= want}
    half_width = hyp_half_width(ci)
    return {'days_inside': need(inside['days'], HYP_MIN_DAYS), 'days_control': need(control['days'], HYP_MIN_DAYS),
            'weekends': need(inside['weekends'], HYP_MIN_WEEKENDS if weekend else 0),
            'ci_half_width': {'have': hyp_round(half_width), 'max': HYP_MAX_HALF_WIDTH,
                              'ok': half_width is not None and half_width <= HYP_MAX_HALF_WIDTH},
            'ci_outside_band': need(int(side != 0), 1),
            'halves_stable': need(int(side != 0 and all(hyp_side(h) == side for h in halves)), 1),
            'perm_pass': need(int(perm['evaluated'] and perm['p'] <= HYP_PERM_P_MAX), 1)}


def hyp_wk_contradicts(index, wk_ci):
    """Does the weekly limit contradict the 5h direction? Only when its whole CI lies on the other side of 1 (a weekly point
    estimate on the other side is within its noise: wk resolves 6x coarser); None when either is unknown."""
    if index is None or wk_ci is None or index == 1:
        return None
    return wk_ci[1] < 1 if index > 1 else wk_ci[0] > 1


def hyp_verdict(counters, ci, perm, wk_contradicts):
    """collecting (data or a test still missing) | flat (enough days, the CI lies inside the band: closed) | not_separable
    (enough days, a CI as narrow as the gate asks still straddles a band edge) | candidate (every item that can be evaluated
    passed, but the promotion is held: the permutation could not be evaluated, or the weekly limit contradicts) | promoted
    (every gate item passed, wk does not contradict). This run's own verdict (the gate); hyp_hysteresis turns it into the
    effective one of the daily runs."""
    if ci is None or any(not counters[k]['ok'] for k in HYP_QUANTITY_ITEMS):
        return 'collecting'
    if HYP_MODE_ECO <= ci[0] and ci[1] <= HYP_MODE_PEAK:
        return 'flat'
    if not counters['ci_outside_band']['ok']:
        return 'not_separable' if counters['ci_half_width']['ok'] else 'collecting'
    if not all(c['ok'] for k, c in counters.items() if k != 'perm_pass'):
        return 'collecting'
    if not perm['evaluated'] or wk_contradicts:
        return 'candidate'
    return 'promoted' if counters['perm_pass']['ok'] else 'collecting'


def hyp_mode(index):
    """The name from the measured sign only: eco (slow burn) below the band, peak (fast) above it, else None."""
    return None if index is None else 'eco' if index < HYP_MODE_ECO else 'peak' if index > HYP_MODE_PEAK else None


def hyp_round(value, digits=3):
    return None if value is None else round(value, digits)


def hyp_ci_json(ci):
    return [round(x, 3) for x in ci] if ci else None


def hyp_evaluate(data, spec):
    """One candidate against the control on the 5h cells of `data` (HypData), wk alongside -> the dict of hypothesis.json."""
    five, wk = data.cells[HYP_LIMIT], data.cells[HYP_ALONGSIDE]
    days, wk_days = hyp_days(five), hyp_days(wk)
    rnd = random.Random(1)
    inside, control = hyp_by_day(five, spec.window), hyp_by_day(five, HYP_CONTROL[1])
    index, ci = hyp_index(inside, control, collections.Counter(days)), hyp_ci(inside, control, days, rnd)
    halves = hyp_halves(inside, control, days)
    perm = hyp_perm(five, spec.window, rnd)
    w_in, w_out = hyp_by_day(wk, spec.window), hyp_by_day(wk, HYP_CONTROL[1])
    w_index, w_ci = hyp_index(w_in, w_out, collections.Counter(wk_days)), hyp_ci(w_in, w_out, wk_days, rnd)
    contradicts = hyp_wk_contradicts(index, w_ci)
    counters = hyp_counters(spec, hyp_stats(inside), hyp_stats(control), index, ci, halves, perm)
    mode = hyp_mode(index)
    return {'id': spec.id, 'registered': spec.registered, 'published_label': spec.published_label, 'expect': spec.expect,
            'window': {'days': list(spec.window.days), 'hours': [list(r) for r in spec.window.hours]},
            'control': {'id': HYP_CONTROL[0], 'days': list(HYP_CONTROL[1].days), 'hours': [list(r) for r in HYP_CONTROL[1].hours]},
            'inside': hyp_stats(inside), 'outside': hyp_stats(control),
            'index': {'value': hyp_round(index), 'ci': hyp_ci_json(ci), 'half_width': hyp_round(hyp_half_width(ci))},
            'halves': [hyp_round(h) for h in halves], 'perm': perm,
            'wk': {'index': hyp_round(w_index), 'ci': hyp_ci_json(w_ci), 'inside': hyp_stats(w_in), 'outside': hyp_stats(w_out),
                   'contradicts': contradicts},
            'counters': counters, 'verdict': hyp_verdict(counters, ci, perm, contradicts), 'mode': mode,
            'contradicts_label': mode is not None and (mode == 'eco') != (spec.expect == 'slow')}


def hyp_unit_json(unit):
    """The cost basis of the indices as hypothesis.json records it."""
    return {'name': unit.name, 'basis': 'U, the unit the daily fit accepted' if unit.name == 'U' else 'plain $ (U not accepted)',
            'alpha': round(unit.alpha, 4), 'multipliers': {f: round(m, 4) for f, m in zip(UNIT_FAMILIES, unit.multipliers)}}


def hypothesis_state(data, now):
    """The gate's view of hypothesis.json (v2): the gate constants, the unit and every seed candidate evaluated on `data`
    (HypData; None = no data yet, plain $), recomputed from the raw axes; reads no file. The daily state adds the hysteresis
    (hyp_hysteresis) and the profile index (hyp_profile_index)."""
    data = data or HypData({HYP_LIMIT: {}, HYP_ALONGSIDE: {}}, PLAIN_USD)
    return {'v': HYP_VERSION, 'updated': int(now), 'limit': HYP_LIMIT, 'alongside': HYP_ALONGSIDE, 'unit': hyp_unit_json(data.unit),
            'gate': hyp_gate(), 'candidates': [hyp_evaluate(data, spec) for spec in HYP_SEEDS]}


def hypothesis_write(state, path=HYPOTHESIS):
    """Write hypothesis.json atomically (the temp file is renamed over the old one)."""
    atomic_write(path, json.dumps(state, indent=1) + '\n')


def hypothesis_read(path=HYPOTHESIS):
    """The previous hypothesis.json for the hysteresis (read-only): the dict of a v2 file, None when it is missing, unreadable
    or of another version (a v1 file holds no hysteresis state and is overwritten by the next daily run)."""
    try:
        with open(path) as f:
            state = json.load(f)
    except (OSError, ValueError):
        return None
    return state if isinstance(state, dict) and state.get('v') == HYP_VERSION else None


def hyp_day(epoch):
    """The UTC date of an epoch as `YYYY-MM-DD` (the unit the hysteresis counts runs in)."""
    return datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc).date().isoformat()


def hyp_clean(state):
    """A hysteresis state {promoted_since, mode, fail_streak} from a file, checked: anything malformed = not promoted."""
    if not isinstance(state, dict):
        return dict(HYP_NOT_PROMOTED)
    since, mode, streak = state.get('promoted_since'), state.get('mode'), state.get('fail_streak')
    if not isinstance(since, str) or mode not in PROFILE_MODE_DIGIT:
        return dict(HYP_NOT_PROMOTED)
    return {'promoted_since': since, 'mode': mode, 'fail_streak': streak if isinstance(streak, int) and streak >= 0 else 0}


def hyp_carried(previous, candidate_id, day):
    """The hysteresis state a daily run on `day` starts from: that candidate's state in the previous file (hypothesis_read), or,
    when the previous run counted the same UTC day, the state before that day, so a second run on one day replaces that day's
    count instead of adding one. Not promoted when the file or the candidate (a new id = a new window) is missing."""
    for c in (previous or {}).get('candidates') or []:
        if isinstance(c, dict) and c.get('id') == candidate_id and isinstance(c.get('hysteresis'), dict):
            h = c['hysteresis']
            return hyp_clean(h.get('before') if h.get('day') == day else h)
    return dict(HYP_NOT_PROMOTED)


def hyp_step(carried, candidate, day):
    """One daily step of the hysteresis of a candidate (owner decision 2026-11-27) -> (state, change). Promotion needs the full
    gate (this run's verdict `promoted` with a measured mode). A promoted window is demoted at once when its index is inside
    1 +/- HYP_BAND (or unknown), or when the gate fails on HYP_DEMOTE_AFTER runs in a row; a passing run resets the count. A
    window whose index has crossed to the other mode is promoted afresh under it when it passes, else demoted."""
    index, mode = candidate['index']['value'], candidate['mode']
    passing = candidate['verdict'] == 'promoted' and mode in PROFILE_MODE_DIGIT
    fresh = {'promoted_since': day, 'mode': mode, 'fail_streak': 0}
    if carried['promoted_since'] is None:
        return (fresh, 'promoted') if passing else (dict(HYP_NOT_PROMOTED), None)
    if index is None or HYP_MODE_ECO <= index <= HYP_MODE_PEAK:
        return dict(HYP_NOT_PROMOTED), 'demoted: the index is inside the band'
    if mode != carried['mode']:
        return (fresh, 'promoted') if passing else (dict(HYP_NOT_PROMOTED), 'demoted: the index crossed to the other mode')
    if passing:
        return dict(carried, fail_streak=0), 'kept'
    streak = carried['fail_streak'] + 1
    if streak >= HYP_DEMOTE_AFTER:
        return dict(HYP_NOT_PROMOTED), 'demoted: the gate failed on %d runs in a row' % streak
    return dict(carried, fail_streak=streak), 'held: the gate failed (%d of %d runs)' % (streak, HYP_DEMOTE_AFTER)


def hyp_hysteresis(state, previous):
    """A hypothesis_state with the hysteresis of the daily runs applied: per candidate `gate_verdict` = this run's own verdict,
    `verdict` = `promoted` while the window stays promoted (held through failing runs), else the gate's, and `hysteresis` =
    {promoted_since, mode, fail_streak, day (the UTC date of state['updated']), before (the state the day started from),
    change}. `previous` = hypothesis_read() (None = nothing promoted before). The daily run writes the result; the read-only
    reports only show it. Returns a new dict; neither argument is changed."""
    day = hyp_day(state['updated'])
    candidates = []
    for c in state['candidates']:
        before = hyp_carried(previous, c['id'], day)
        after, change = hyp_step(before, c, day)
        candidates.append(dict(c, gate_verdict=c['verdict'], verdict='promoted' if after['promoted_since'] else c['verdict'],
                               hysteresis=dict(after, day=day, before=before, change=change)))
    return dict(state, candidates=candidates)


def hyp_profile_index(state, slot_load):
    """A hypothesis state with the profile index added (owner decision 2026-11-27): `profile_norm` = {mean_index: m of
    profile_norm over `slot_load`, basis} and per candidate `profile_index` = its index / m when it is promoted (what profile
    lines 3, 4 and 8 carry), else None. The gate index stays relative to the control. Returns a new dict."""
    promotions = hyp_promotions(state)
    norm = profile_norm(promotions, slot_load)
    promoted = {p.id for p in promotions}
    return dict(state, profile_norm={'mean_index': round(norm, 4), 'basis': PROFILE_NORM_BASIS},
                candidates=[dict(c, profile_index=hyp_round(c['index']['value'] / norm) if c['id'] in promoted else None)
                            for c in state['candidates']])


def hyp_promotions(state):
    """The promoted windows of a hypothesis state (verdict `promoted` with a measured mode; after hyp_hysteresis that includes
    a window held through failing runs), in the order of HYP_SEEDS, with the gate index; [] for None. The only source of the
    `modes` profile: nothing else promotes a window."""
    out = []
    for c in (state or {}).get('candidates', []):
        if c['verdict'] == 'promoted' and c['mode'] in PROFILE_MODE_DIGIT and c['index']['value']:
            window = HypWindow(tuple(c['window']['days']), tuple(tuple(r) for r in c['window']['hours']))
            out.append(Promotion(c['id'], window, c['index']['value'], c['mode']))
    return out


HYP_ITEM_LABELS = (('days_inside', 'days in'), ('days_control', 'days ctl'), ('weekends', 'weekends'),
                   ('ci_half_width', 'CI half-width'), ('ci_outside_band', 'CI'), ('halves_stable', 'halves'), ('perm_pass', 'perm'))


def hyp_counter_text(label, counter):
    """`label have/need` (`have/<=max` for an upper bound; `-` = unknown)."""
    have = '-' if counter['have'] is None else '%g' % counter['have']
    return '%s %s/%s' % (label, have, '<=%g' % counter['max'] if 'max' in counter else '%g' % counter['need'])


def hypothesis_lines(state):
    """The short human table of --hypothesis (and of the --burn candidate section): per candidate the 5h index with its CI,
    the weekly index alongside, the verdict and the name (from the measurement only), then the have/need of every gate item."""
    gate, unit = state['gate'], state['unit']['name']
    ci = lambda c: '%.2f..%.2f' % tuple(c) if c else '-'
    value = lambda v: '%.2f' % v if v is not None else '-'
    lines = ['hypotheses on the %s limit in %s (%s): window points per %s over the weekday control %s; %s alongside (shown, '
             'must not contradict, not a gate item); names only from the measured index' % (
                 state['limit'], unit, state['unit']['basis'], unit, HYP_CONTROL[0], state['alongside']),
             'gate: >= %d days with data in each group (>= %d weekends for a weekend window), 90%% CI half-width <= %g and outside '
             '1 +/- %g, both halves on that side, permutation vs the control p <= %g (weekday windows: block placement, the '
             'weekend: whole-day relabelling; %d placements); all pass -> promoted' % (
                 gate['days_each_group'], gate['weekends'], gate['ci_half_width_max'], gate['ci_band'], gate['perm_p_max'],
                 gate['perm_placements']),
             'a promoted window is demoted when its index is inside the band, or when the gate fails on %d daily runs in a row' % (
                 gate['demote_after_runs'])]
    for c in state['candidates']:
        wk = c['wk']
        lines.append('')
        lines.append('%-16s expect %-4s %s idx %-5s CI %-11s %s idx %-5s CI %-11s %-13s mode %s%s%s' % (
            c['id'], c['expect'], state['limit'], value(c['index']['value']), ci(c['index']['ci']), state['alongside'],
            value(wk['index']), ci(wk['ci']), c['verdict'], c['mode'] or '-',
            ' (contradicts the published label)' if c['contradicts_label'] else '',
            ' (%s contradicts the %s direction)' % (state['alongside'], state['limit']) if wk['contradicts'] else ''))
        hysteresis = c.get('hysteresis') or {}
        if hysteresis.get('promoted_since'):
            lines.append('  promoted since %s%s%s' % (
                hysteresis['promoted_since'],
                '; held: the gate says %s, failed on %d of %d runs' % (c['gate_verdict'], hysteresis['fail_streak'], gate['demote_after_runs'])
                if c.get('gate_verdict') != 'promoted' else '',
                '; profile idx %s (vs the all-hours average)' % value(c['profile_index']) if c.get('profile_index') is not None else ''))
        elif (hysteresis.get('change') or '').startswith('demoted'):
            lines.append('  %s' % hysteresis['change'])
        perm = c['perm']
        lines.append('  have/need: ' + '  '.join(hyp_counter_text(label, c['counters'][key]) for key, label in HYP_ITEM_LABELS)
                     + ('  (p %g, n %d)' % (perm['p'], perm['n']) if perm['evaluated'] else ''))
        if perm['evaluated'] and perm.get('null') == 'days':
            lines.append('  permutation: whole-day relabelling on the hours %s UTC (window idx there %s)' % (
                ','.join('%02d-%02d' % tuple(r) for r in perm['hours']), value(perm['observed'])))
        if not perm['evaluated']:
            lines.append('  permutation not evaluated: %s' % perm['reason'])
    return lines


def hypothesis_now():
    """The hypotheses evaluated now, read-only: the raw axes, the unit the daily run accepted (unit_from_profile), the known
    windows and the profile's flagged outside-use hours left out; the hysteresis step from the last hypothesis.json and the
    profile index over the profile's load line are applied in memory (nothing is written, so a report never advances a
    count). -> (state, HypData), None without data."""
    rows, buckets = read_history_rows(), unit_buckets(token_axis_paths())
    if not rows or not buckets:
        return None
    data = hyp_data(rows, buckets, unit_from_profile(), [(w.start, w.end) for w in read_known_outside()] + flagged_spans())
    if not data.cells[HYP_LIMIT] and not data.cells[HYP_ALONGSIDE]:
        return None
    state = hyp_hysteresis(hypothesis_state(data, time.time()), hypothesis_read())
    return hyp_profile_index(state, profile_slot_load()), data


def hyp_header(data):
    """The first line of --hypothesis: the days of the 5h and wk cells and the span of the 5h ones in UTC."""
    days = {limit: hyp_days(cells) for limit, cells in data.cells.items()}
    iso = lambda day: datetime.datetime.fromtimestamp(day * 86400, datetime.timezone.utc).date().isoformat() if day is not None else '-'
    five = days[HYP_LIMIT]
    return '%s segments: %d days (%s .. %s UTC); %s segments: %d days; cost unit %s' % (
        HYP_LIMIT, len(five), iso(five[0] if five else None), iso(five[-1] if five else None), HYP_ALONGSIDE,
        len(days[HYP_ALONGSIDE]), data.unit.name)


def hypothesis_report():
    """--hypothesis [--account KEY]: the candidates evaluated now (hypothesis_now; read-only, nothing is written)."""
    got = hypothesis_now()
    if got is None:
        print('no usable segments yet (need history steps of one 5h / weekly window plus token buckets)')
        return
    state, data = got
    print(hyp_header(data))
    print('\n'.join(hypothesis_lines(state)))


def collect_guarded():
    """--collect, the one entry for the status lines: the collector. A crash is counted; after
    COLLECT_STOP_AFTER in a row it stops for good (the status lines then do not even start it) until `--resume`."""
    stop, fp = os.path.join(HSL_STATE, 'collect-stopped.lock'), os.path.join(HSL_STATE, 'collect-fails')
    if os.path.exists(stop):
        return
    try:
        collect_main()
    except Exception as e:
        try:
            os.makedirs(HSL_STATE, exist_ok=True)
            try:
                n = int(open(fp).read().split()[0]) + 1
            except (OSError, ValueError, IndexError):
                n = 1
            msg = '%s: %s' % (type(e).__name__, str(e)[:160].replace('\n', ' '))
            atomic_write(fp, '%d %d %s\n' % (n, time.time(), msg))
            if n >= COLLECT_STOP_AFTER:
                atomic_write(stop, 'stopped: %s UTC\nreason: %s (crash #%d in a row)\neffect: the collector (activity, work/spd) does not run; the status lines still record their own response limits\nresume: python3 -I %s --resume   (or delete this file)\n' % (
                    datetime.datetime.fromtimestamp(time.time(), datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S'), msg, n, os.path.abspath(__file__)))
        except Exception:
            pass
    else:
        try:
            os.remove(fp)
        except OSError:
            pass


def health():
    """--health: the state of the collector (nothing written)."""
    def rd(n, d=HSL_STATE):
        try:
            return open(os.path.join(d, n)).read().strip()
        except OSError:
            return ''
    print('collector: %s' % ('STOPPED: %s' % rd('collect-stopped.lock') if rd('collect-stopped.lock') else
                             'ok' if not rd('collect-fails') else 'failing (%s)' % rd('collect-fails')))
    if rd('collect-stopped.lock'):
        print('-> `python3 -I %s --resume` after fixing the cause' % os.path.abspath(__file__))


def main():
    if '--burn-table' in sys.argv[1:]:
        burn_table(width=burn_table_width(sys.argv[1:]))
        return
    if '--hypothesis' in sys.argv[1:]:
        hypothesis_report()
        return
    if '--burn' in sys.argv[1:]:
        burn_report()
        unit_report()
        return
    if '--health' in sys.argv[1:]:
        health()
        return
    if '--quarantine-history' in sys.argv[1:]:
        quarantine_history(HISTORY, WKRESET, dry_run='--dry-run' in sys.argv[1:])
        return
    if '--resume' in sys.argv[1:]:
        for d, n in ((HSL_STATE, 'collect-stopped.lock'), (HSL_STATE, 'collect-fails')):
            try:
                os.remove(os.path.join(d, n))
            except OSError:
                pass
        print('resumed: collector errors cleared')
        return
    if '--collect' in sys.argv[1:]:
        collect_guarded()
        return
    if '--account' not in sys.argv[1:] and '--wk-x100' not in sys.argv[1:]:   # no account named: every account in turn (by hand)
        others = [k for k, _ in ACCOUNTS if k != ACCT]
        analyze_account()
        for k in others:
            subprocess.run([sys.executable, '-I', os.path.abspath(__file__), '--account', k] + sys.argv[1:], check=False)
        return
    analyze_account()


PROFILE_FLAT, PROFILE_MODES = 'flat', 'modes'      # profile line 6; the status line reads lines 5 and 8 only when it is `modes`
PROFILE_MODE_DIGIT = {'eco': '0', 'peak': '2'}    # line 5 inside a promoted window; every other hour is 1 (no mode)
PROFILE_NORM_BASIS = ('load-weighted mean of the gate index over the hours of the week (the promoted index inside a promoted '
                      'window, 1 elsewhere; weights = the mean U per hour of the week, profile line 2); profile lines 3/4/8 = '
                      'index / mean_index, line 4 elsewhere = 1 / mean_index')


def profile_promotion_of(promotions, slot):
    """The promoted window (the first of `promotions`) that holds a slot of the week (epoch hour % 168), None outside them."""
    return next((p for p in promotions if hyp_inside(p.window, slot // 24, slot % 24)), None)


def profile_norm(promotions, slot_load):
    """m = the load-weighted mean of the gate index over the 168 hours of the week (owner decision 2026-11-27): the index of
    the promoted window that holds an hour (profile_promotion_of), 1 in every other hour, weighted by `slot_load` (the mean U
    per hour of the week; profile line 2 up to the scale). Why: the gate index is relative to the control, but the scale
    (line 1), the load (line 2) and the work base (line 7) average all hours, and the status line expects L2[i] x L4[i] / 100
    per hour (calc_bo, calc_rel). Dividing every speed by m makes the load-weighted mean of L4 exactly 100, so the expected
    use of a week of load equals the flat profile's and only its spread over the hours changes. 1 without a promotion or load."""
    total = sum(slot_load or ())
    if not promotions or total <= 0:
        return 1.0
    weighted = 0.0
    for slot, load in enumerate(slot_load):
        hit = profile_promotion_of(promotions, slot)
        weighted += load * (hit.index if hit is not None else 1.0)
    return weighted / total


def profile_modes(promotions, slot_load=None):
    """Lines 3, 4, 5, 6 and 8 of the profile for the promoted windows (hyp_promotions; docs/analysis-model-a2.md "Consumers"),
    the speeds renormalised to the all-hours average by m = profile_norm(promotions, slot_load) (m = 1 without `slot_load`).
    Inside a promoted window (the first that holds a slot of the week, slot = epoch hour % 168): L4 and L8 = its index / m x100,
    L5 = 0 (eco) / 2 (peak); everywhere else L4 = 1 / m x100, L8 0, L5 1. L3 = `eco - peak` x100 (index / m), `-` for a mode not
    promoted (several windows of one mode: the index nearest 1, the cautious one; L8 holds each window's own). No promotion =
    the flat shape."""
    norm = profile_norm(promotions, slot_load)
    x100 = lambda index: str(int(round(index / norm * 100)))
    speed, digits, factor = [x100(1.0)] * SLOTS, ['1'] * SLOTS, ['0'] * SLOTS
    for slot in range(SLOTS):
        hit = profile_promotion_of(promotions, slot)
        if hit is not None:
            speed[slot] = factor[slot] = x100(hit.index)
            digits[slot] = PROFILE_MODE_DIGIT[hit.mode]
    by_mode = {mode: min((p.index for p in promotions if p.mode == mode), key=lambda x: abs(x - 1), default=None)
               for mode in PROFILE_MODE_DIGIT}
    l3 = ' '.join('-' if v is None else x100(v) for v in (by_mode['eco'], None, by_mode['peak']))
    return l3, ' '.join(speed), ''.join(digits), PROFILE_MODES if promotions else PROFILE_FLAT, ' '.join(factor)


def profile_text(load, work_base, updated, scale, coverage_days, promotions=(), slot_load=None):
    """The 8 lines of the shell-readable profile (docs/architecture.md "Profile format"): `load` = line 2 and `work_base` =
    line 7 as text (`-` when unknown), the scale `-` when None; lines 3-6 and 8 from profile_modes(promotions, slot_load): the
    flat shape (`- - -`, 168 x 100, 168 x 1, `flat`, 168 x 0) without a promotion, else `modes` with the promoted windows,
    renormalised over `slot_load` (the mean U per hour of the week)."""
    l3, l4, l5, l6, l8 = profile_modes(promotions, slot_load)
    return '%d %s %.1f\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' % (
        updated, ('%.6f' % scale) if scale else '-', coverage_days, load, l3, l4, l5, l6, work_base, l8)


def profile_slot_load(path=OUT):
    """Profile line 2 (the load per hour of the week) as 168 numbers for the profile index of the read-only reports; None when
    the profile, its line 2 or a number is missing (read-only)."""
    try:
        with open(path) as f:
            lines = f.read().split('\n')
        values = [float(x) for x in lines[1].split()]
    except (OSError, IndexError, ValueError):
        return None
    return values if len(values) == SLOTS else None


def burn_factors_of(hypotheses, error=None):
    """The slim `burn_factors` of profile.json: the profile shape, the promoted windows (hyp_promotions) and per candidate of
    `hypotheses` (hypothesis_state, with the hysteresis and the profile index when the daily run added them) its effective
    verdict, the gate's own, the 5h index, 90 % CI, profile index, measured mode, the wk index alongside, since when it is
    promoted and its failing runs; a note instead of the candidates while they are not evaluated (None), with `error` when the
    evaluation failed."""
    promoted = [p.id for p in hyp_promotions(hypotheses)]
    if hypotheses is None:
        candidates = 'not evaluated: %s' % error if error else 'not evaluated yet'
    else:
        candidates = {c['id']: {'verdict': c['verdict'], 'gate_verdict': c.get('gate_verdict', c['verdict']),
                                'index': c['index']['value'], 'ci': c['index']['ci'], 'profile_index': c.get('profile_index'),
                                'mode': c['mode'], 'wk_index': c['wk']['index'],
                                'promoted_since': (c.get('hysteresis') or {}).get('promoted_since'),
                                'fail_streak': (c.get('hysteresis') or {}).get('fail_streak', 0)} for c in hypotheses['candidates']}
    return {'shape': PROFILE_MODES if promoted else PROFILE_FLAT, 'promoted': promoted,
            'limit': hypotheses['limit'] if hypotheses else HYP_LIMIT, 'unit': hypotheses['unit']['name'] if hypotheses else None,
            'candidates': candidates, 'detail': os.path.basename(HYPOTHESIS)}


def analyze_account():
    """The daily analysis of this run's Claude account (ACCT): its own state, limit/token axes and profile."""
    if not os.path.isdir(PROJECTS):                  # no Claude Code here: connection profiles only
        write_conn_profiles(time.time(), {})
        return
    os.makedirs(ANTH_DIR, exist_ok=True)
    lock = open(os.path.join(ANTH_DIR, 'analyze.mutex'), 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return                                      # another run is active
    args, override = sys.argv[1:], None
    if '--wk-x100' in args and '--reset' in args:
        override = (int(args[args.index('--wk-x100') + 1]), int(args[args.index('--reset') + 1]))

    try:
        st = json.load(open(STATE))
    except Exception:
        st = {}
    rescan = st.get('v') != STATE_VERSION
    if rescan:                            # record layout changed: rescan the transcripts, keep the old per-slot cost
        st = {k: st[k] for k in ('frozen', 'cal') if k in st}
    st['v'] = STATE_VERSION
    st.setdefault('files', {}); st.setdefault('msgs', {}); st.setdefault('cal', None); st.setdefault('frozen', {})

    now = time.time()
    for f in glob.glob(PROJECTS + '/**/*.jsonl', recursive=True):
        if os.path.getmtime(f) >= now - KEEP_DAYS * 86400:
            scan(f, st)
    imported = {}
    for d in sorted(glob.glob(os.path.join(IMPORTS, '*'))) if ACCT == ANTHROPIC else []:   # copies of other machines' transcripts (read-only; the default account's)
        host = re.sub(r'\W', '_', os.path.basename(d))
        if not os.path.isdir(d):
            continue
        for f in glob.glob(d + '/**/*.jsonl', recursive=True):
            if os.path.getmtime(f) >= now - KEEP_DAYS * 86400:
                scan(f, st, host)
        imported[host] = 0
    cut = int((now - KEEP_DAYS * 86400) // SLOT)
    for k, v in st['msgs'].items():                  # expiring messages: keep their cost per slot
        if v[0] < cut and not rescan:            # after a rescan the old slots are already in 'frozen'
            st['frozen'][str(v[0])] = st['frozen'].get(str(v[0]), 0.0) + v[1]
    st['msgs'] = {k: v for k, v in st['msgs'].items() if v[0] >= cut}
    st['frozen'] = {k: v for k, v in st['frozen'].items() if int(k) >= int((now - FROZEN_DAYS * 86400) // SLOT)}
    st['files'] = {k: v for k, v in st['files'].items() if os.path.exists(k)}
    try:
        tok_new = append_tokens(st['msgs'], now)
        for host in imported:
            imported[host] = {'messages': sum(1 for v in st['msgs'].values() if len(v) > 13 and v[13] == host),
                              'token_buckets_appended': append_tokens(st['msgs'], now, '%s@%s' % (TOKENS, host), host)}
    except OSError as e:
        tok_new = 'error: %s' % e
    # ---- unit U (R1, slice 4): refit daily on the 5h blocks of the last UNIT_FIT_DAYS days; plain $ unless it is accepted ----
    known = read_known_outside()
    h_rows, u_buckets = read_history_rows(), unit_buckets(token_axis_paths())
    try:
        fit = unit_fit(*unit_blocks(h_rows, u_buckets, known)) if h_rows and u_buckets else \
            UnitFit(PLAIN_USD, False, 'no limit history or token axis yet')
    except Exception as e:                            # never lose the profile because of the fit: plain $
        print('unit fit failed: %s: %s' % (type(e).__name__, e), file=sys.stderr)
        fit = UnitFit(PLAIN_USD, False, 'error: %s: %s' % (type(e).__name__, e))
    unit = fit.unit
    o_hours, o_flag, o_med, o_known = outside_use(now, st['msgs'], unit, known)
    o_skip = set(o_flag) | o_known                    # outside use: not my cost (the detector's hours and the known windows)
    excluded = [(w.start, w.end) for w in known] + [(s * SLOT, (s + 1) * SLOT) for s in o_flag]
    u_scale = unit_scale(h_rows, u_buckets, unit, excluded) if h_rows and u_buckets else None
    # ---- hypotheses (R1, slices 5-6): 5h index in the accepted unit + the gate, the hysteresis of the daily runs (the state of
    # the last hypothesis.json); a promoted window is the only way to `modes` ----
    hypotheses, hyp_error = None, None
    try:
        hypotheses = hyp_hysteresis(hypothesis_state(hyp_data(h_rows, u_buckets, unit, excluded), now), hypothesis_read())
    except Exception as e:                            # never lose the profile because of the hypotheses: flat
        hyp_error = '%s: %s' % (type(e).__name__, e)
        print('hypotheses not evaluated: %s' % hyp_error, file=sys.stderr)

    buckets, u_slots = collections.defaultdict(float), collections.defaultdict(float)
    for v in st['msgs'].values():
        buckets[v[0]] += v[1]
        u_slots[v[0]] += message_u(v, unit)
    for k, c in st['frozen'].items():
        buckets[int(k)] += c
    cur = int(now) // SLOT

    # ---- weekly profile: mean cost ($) and U per slot-of-week over the last PROFILE_DAYS (missing = 0; inside the message state) ----
    first = min(buckets) if buckets else cur
    cov0 = max(first, cur - PROFILE_DAYS * 24)
    occ, tot, tot_u = [0] * SLOTS, [0.0] * SLOTS, [0.0] * SLOTS
    for s in range(cov0, cur):
        occ[s % SLOTS] += 1
        tot[s % SLOTS] += buckets.get(s, 0.0)
        tot_u[s % SLOTS] += u_slots.get(s, 0.0)
    mean = [tot[i] / occ[i] if occ[i] else 0.0 for i in range(SLOTS)]
    mean_u = [tot_u[i] / occ[i] if occ[i] else 0.0 for i in range(SLOTS)]

    # ---- calibration: % of the weekly limit per U (R1: k_wk over the weekly segments of several weeks; plain $ = U while the
    # unit is not accepted). Fewer than UNIT_KWK_MIN_POINTS: the previous scale of the same unit, else this week's ratio. ----
    lim = override or last_limits()
    scale, basis, prev = None, 'none', st.get('cal') or None
    if not override and u_scale and u_scale.k_wk:
        scale, basis = u_scale.k_wk, 'multi-week: %.1f wk points / %s %.2f over %d weekly segments of the last %d days' % (
            u_scale.wk_points, unit.name, u_scale.u, u_scale.segments, UNIT_KWK_DAYS)
        st['cal'] = {'scale': scale, 'at': now, 'unit': unit.name, 'basis': 'multi-week'}
    elif not override and prev and prev.get('unit', '$') == unit.name:
        scale, basis = prev['scale'], 'previous calibration (%s, %s)' % (prev.get('basis', 'week-to-date'), unit.name)
    elif lim and lim[1] > now - 3600:                 # the bootstrap (a new account, a change of the unit) and the test override
        wk_pct, week_start = (lim[0] + wk_credit_of(lim[1])) / 100.0, lim[1] - 604800
        week_cost = sum(c for s, c in u_slots.items() if s * SLOT >= week_start)
        o_wk = sum(o_hours[s][1] for s in o_skip if s * SLOT >= week_start)
        o_cost = sum(u_slots.get(s, 0.0) for s in o_skip if s * SLOT >= week_start)
        wk_pct, week_cost = wk_pct - o_wk, week_cost - o_cost
        cur_text = '$' if unit.name == '$' else 'U '
        if wk_pct >= 1.0 and week_cost > 0:
            scale, basis = wk_pct / week_cost, 'this week: %.1f%% / %s%.2f' % (wk_pct, cur_text, week_cost) + (
                ' (without %d outside-use hours: %.0f%% / %s%.2f)' % (len([s for s in o_skip if s * SLOT >= week_start]), o_wk, cur_text, o_cost) if o_wk or o_cost else '')
            if not override:
                st['cal'] = {'scale': scale, 'at': now, 'unit': unit.name, 'basis': 'week-to-date'}

    if scale is not None:
        line2 = ' '.join(str(int(round(m * scale * 1000))) for m in mean_u)   # MATRIX 1 (my load): thousandths of a % of the weekly limit per hour of the week
    else:
        line2 = '-'
    # line 7: MY USUAL PACE WHILE WORKING - thousandths of a % of the weekly limit per ACTIVE hour (idle hours excluded,
    # unlike matrix 1); the base of `work`. "-" until there is a calibration
    ar_usd, act_hours = active_rate([(v[8] if len(v) > 8 else v[0] * SLOT, v[1]) for v in st['msgs'].values()], cov0, cur)
    ar_u, _ = active_rate([(v[8] if len(v) > 8 else v[0] * SLOT, message_u(v, unit)) for v in st['msgs'].values()], cov0, cur)
    line7 = '%d' % round(ar_u * scale * 1000) if scale and ar_u else '-'
    # the promoted speeds renormalised to the all-hours average over the load of line 2 (profile_norm); the index stays in
    # hypothesis.json relative to the control, `profile_index` next to it
    if hypotheses is not None:
        hypotheses = hyp_profile_index(hypotheses, mean_u)
    atomic_write(OUT, profile_text(line2, line7, now, scale, (cur - cov0) / 24.0, hyp_promotions(hypotheses), mean_u))

    # ---- token burn per model / per registered window (hypothesis.json ids) / per hour of day, over the profile window ----
    hours = max((cur - cov0), 1.0)
    window_of_slot = lambda slot: hyp_window_of(slot * SLOT // 86400, slot * SLOT % 86400 // 3600)
    by_window = lambda: {window_id: 0.0 for window_id, _ in HYP_WINDOWS}
    window_hours, window_cost, window_out = by_window(), by_window(), by_window()
    for s_ in range(cov0, cur):
        window = window_of_slot(s_)
        window_hours[window] = window_hours.get(window, 0.0) + 1.0
        window_cost[window] = window_cost.get(window, 0.0) + buckets.get(s_, 0.0)
    models, by_hour, tot_tok = {}, [0.0] * 24, {'input': 0, 'output': 0, 'cache_read': 0, 'cache_write': 0}
    for slot, c, key, i_, o_, cr_, cw_, *_ in st['msgs'].values():
        if not (cov0 <= slot < cur):
            continue
        window = window_of_slot(slot)
        by_hour[(slot * SLOT // 3600) % 24] += c
        window_out[window] = window_out.get(window, 0.0) + o_
        m = models.setdefault(key, {'messages': 0, 'cost_usd': 0.0,
                                    'tokens': {'input': 0, 'output': 0, 'cache_read': 0, 'cache_write': 0},
                                    'cost_usd_by_window': by_window()})
        m['messages'] += 1
        m['cost_usd'] += c
        m['cost_usd_by_window'][window] = m['cost_usd_by_window'].get(window, 0.0) + c
        for k_, v_ in (('input', i_), ('output', o_), ('cache_read', cr_), ('cache_write', cw_)):
            m['tokens'][k_] += v_
            tot_tok[k_] += v_
    total_cost = sum(m['cost_usd'] for m in models.values()) or 1.0
    for m in models.values():
        m['share_of_cost'] = round(m['cost_usd'] / total_cost, 3)
        m['output_tokens_per_hour'] = round(m['tokens']['output'] / hours)
        m['cost_usd'] = round(m['cost_usd'], 2)
        m['cost_usd_by_window'] = {k_: round(x, 2) for k_, x in m['cost_usd_by_window'].items()}

    # ---- long-term daily measures log: one line per completed UTC day (survives the 15-day state window) ----
    have = set()
    try:
        have = {json.loads(l)['day'] for l in open(MEASURES) if l.strip()}
    except OSError:
        pass
    days = collections.defaultdict(lambda: {'cost_usd': 0.0, 'messages': 0, 'tokens': {'input': 0, 'output': 0, 'cache_read': 0, 'cache_write': 0}, 'models': {}})
    for slot, c, key, i_, o_, cr_, cw_, *_ in st['msgs'].values():
        day = time.strftime('%Y-%m-%d', time.gmtime(slot * SLOT))
        d = days[day]
        d['cost_usd'] += c; d['messages'] += 1
        for k_, v_ in (('input', i_), ('output', o_), ('cache_read', cr_), ('cache_write', cw_)):
            d['tokens'][k_] += v_
        dm = d['models'].setdefault(key, {'cost_usd': 0.0, 'output': 0})
        dm['cost_usd'] += c; dm['output'] += o_
    wk_last = {time.strftime('%Y-%m-%d', time.gmtime(r_.t)): r_.wk for r_ in read_history_rows() if not r_.stale}
    today = time.strftime('%Y-%m-%d', time.gmtime(now))
    first_day = time.strftime('%Y-%m-%d', time.gmtime(cut * SLOT + 86400))      # first day with full data
    new = [d for d in sorted(days) if d < today and d >= first_day and d not in have]
    if new:
        with open(MEASURES, 'a') as f:
            for d in new:
                r = days[d]
                r['day'] = d
                r['cost_usd'] = round(r['cost_usd'], 3)
                for dm in r['models'].values():
                    dm['cost_usd'] = round(dm['cost_usd'], 3)
                if d in wk_last:
                    r['wk_pct_x100_last_sample'] = wk_last[d]
                f.write(json.dumps(r, separators=(',', ':')) + '\n')

    summary = {
        'updated': int(now), 'messages': len(st['msgs']), 'coverage_days': round((cur - cov0) / 24.0, 1),
        'scale_pct_per_unit': scale, 'scale_unit': unit.name, 'calibration': basis,
        'unit': unit_json(fit, u_scale),
        'avg_weekly_cost_usd': round(sum(mean), 2),
        'avg_weekly_u': round(sum(mean_u), 2),
        'avg_weekly_pct_at_scale': round(sum(mean_u) * scale, 1) if scale else None,
        'active_hours': round(act_hours, 1),
        'cost_usd_per_active_hour': round(ar_usd, 2) if ar_usd else None,
        'u_per_active_hour': round(ar_u, 2) if ar_u else None,
        'wk_pct_per_active_hour (work base)': round(ar_u * scale, 3) if scale and ar_u else None,
        'token_log_buckets_appended': tok_new,
        'imports': imported or 'none (copies of other machines\' ~/.claude/projects go to %s/<host>/)' % IMPORTS,
        'outside_use': {
            'unit': unit.name,
            'median_5h_pct_per_u': round(o_med, 3) if o_med else None,
            'hours_seen': len(o_hours),
            'status': 'active' if o_med and sum(1 for sl, h in o_hours.items() if h[2] >= OUT_MIN_USD and sl not in o_known) >= OUT_MIN_HOURS else
                      'collecting (%d/%d hours with >= %g U)' % (sum(1 for sl, h in o_hours.items() if h[2] >= OUT_MIN_USD and sl not in o_known), OUT_MIN_HOURS, OUT_MIN_USD),
            'flagged_hours_utc (excess 5h points)': {time.strftime('%Y-%m-%d %H', time.gmtime(s_ * SLOT)): x for s_, x in sorted(o_flag.items())},
            'excess_5h_points_total': round(sum(o_flag.values()), 1),
            'known_windows': [{'start': utc_text(w.start), 'end': utc_text(w.end), 'reason': w.reason} for w in known],
            'known_windows_file': os.path.basename(KNOWN_OUTSIDE) + ' (this folder; edited by the owner, never written here)',
            'rule': '5h step > %.0fx median x local U + %.0f points; the hours of the known windows are outside use by the owner\'s word; '
                    'both are excluded from the calibration, k_wk and the hypotheses' % (OUT_RATIO, OUT_MIN_PTS)},
        'cost_usd_by_window': {k_: round(x, 2) for k_, x in window_cost.items()},
        'wall_hours_covered': hours,
        'tokens_total': tot_tok,
        'output_tokens_per_hour': round(tot_tok['output'] / hours),
        'cost_usd_per_hour_by_window': {k_: round(window_cost[k_] / h_, 2) if h_ else None for k_, h_ in window_hours.items()},
        'output_tokens_per_hour_by_window': {k_: round(window_out.get(k_, 0.0) / h_) if h_ else None for k_, h_ in window_hours.items()},
        'cost_usd_by_hour_utc_avg_per_day': [round(x / max(hours / 24.0, 1), 2) for x in by_hour],
        'burn_factors': burn_factors_of(hypotheses, hyp_error),
        'models': models,
        'daily_measures_appended': new,
        'assumptions': 'cache write 1.25x/2x of input, Haiku 5.5 cache read 0.1x - assumed; only ratios matter',
    }
    if not override:
        tmp = STATE + '.tmp'
        json.dump(st, open(tmp, 'w'))
        os.replace(tmp, STATE)
    try:
        summary['connections'] = write_conn_profiles(now, {k: v for k, v in st['msgs'].items() if len(v) < 14})   # this machine only
    except Exception as e:                            # never lose the Claude profile because of another harness
        summary['connections'] = 'error: %s' % e
    if hypotheses is not None:
        try:
            hypothesis_write(hypotheses)              # v2 over whatever was there (an older file is never merged)
        except OSError as e:
            print('hypothesis.json not written: %s' % e, file=sys.stderr)
    atomic_write(OUT + '.json', json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == '__main__':
    main()
