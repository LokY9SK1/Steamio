"""Steam public API client.

Uses only publicly available, key-free endpoints:
  - ISteamApps/GetAppList            (full app index)
  - store.steampowered.com/api/appdetails  (details, prices per country)
  - ISteamUserStats/GetNumberOfCurrentPlayers (concurrent players)
  - ISteamChartsService/GetMostPlayedGames    (most played by CCU)
  - store.steampowered.com/appreviews (review score summary)
  - steamspy.com/api.php             (top 100 played/owned lists)
  - steamcharts.com (HTML, best effort) - historical daily/monthly players

Optional Steam Web API key (configured in Settings UI) enables
IStoreService/GetAppList for a fresher app index.

All requests go through a token-bucket rate limiter and a two-level
cache (memory + SQLite) to avoid unnecessary API traffic.
"""

import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import db

USER_AGENT = "SteamIO/1.0 (open-source Steam data dashboard)"

# Endpoints the user can see in the Settings page.
API_KEY_URL = "https://steamcommunity.com/dev/apikey"


class TokenBucket:
    def __init__(self, rate_per_sec, burst=5):
        self.rate = rate_per_sec
        self.burst = burst
        self.tokens = burst
        self.updated = time.monotonic()
        self.lock = threading.Lock()

    def take(self):
        while True:
            with self.lock:
                now = time.monotonic()
                self.tokens = min(
                    self.burst, self.tokens + (now - self.updated) * self.rate
                )
                self.updated = now
                if self.tokens >= 1:
                    self.tokens -= 1
                    return
                wait = (1 - self.tokens) / self.rate
            time.sleep(min(wait, 0.5))


# Conservative global limiter shared by all Steam hosts.
_bucket = TokenBucket(rate_per_sec=4, burst=6)

_mem_cache = {}
_mem_lock = threading.Lock()
MEM_CACHE_MAX = 256

error_log = []          # ring buffer of recent API failures (for status page)
_error_lock = threading.Lock()

stats_counters = {"requests": 0, "cache_hits": 0, "errors": 0}


def _log_error(source, message):
    with _error_lock:
        error_log.append(
            {"source": source, "message": message[:300], "ts": int(time.time())}
        )
        del error_log[:-50]
    stats_counters["errors"] += 1


def get_stats():
    return {
        "requests": stats_counters["requests"],
        "cache_hits": stats_counters["cache_hits"],
        "errors": stats_counters["errors"],
        "recent_errors": list(error_log)[-10:],
    }


def _mem_get(key):
    with _mem_lock:
        item = _mem_cache.get(key)
        if item and (time.time() - item[1]) < item[2]:
            return item[0]
        if item:
            _mem_cache.pop(key, None)
    return None


def _mem_put(key, value, ttl):
    with _mem_lock:
        if len(_mem_cache) >= MEM_CACHE_MAX:
            _mem_cache.pop(next(iter(_mem_cache)))
        _mem_cache[key] = [value, time.time(), ttl]


def http_get(url, timeout=15, retries=2):
    """GET a URL, return bytes. Raises on failure after retries."""
    last_err = None
    for attempt in range(retries + 1):
        _bucket.take()
        stats_counters["requests"] += 1
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            last_err = e
            if e.code == 429:
                time.sleep(3)
                continue
            if e.code >= 500 and attempt < retries:
                time.sleep(1 + attempt)
                continue
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            last_err = e
            if attempt < retries:
                time.sleep(1 + attempt)
                continue
            raise
    raise last_err


def http_get_json(url, timeout=15, retries=2):
    raw = http_get(url, timeout=timeout, retries=retries)
    return json.loads(raw.decode("utf-8", "replace"))


# --------------------------------------------------------------------------
# Cached endpoint helpers. DB cache persists across restarts; memory cache
# keeps hot endpoints fast.
# --------------------------------------------------------------------------

def _cached_json(key, ttl_seconds, fetch, use_db_cache=True):
    val = _mem_get(key)
    if val is not None:
        stats_counters["cache_hits"] += 1
        return val
    if use_db_cache:
        raw = db.cache_get(key, ttl_seconds)
        if raw:
            try:
                val = json.loads(raw)
                stats_counters["cache_hits"] += 1
                _mem_put(key, val, min(ttl_seconds, 120))
                return val
            except (ValueError, TypeError):
                pass
    try:
        val = fetch()
    except Exception as e:  # graceful degradation
        _log_error(key.split(":")[0], str(e))
        raise
    _mem_put(key, val, min(ttl_seconds, 120))
    if use_db_cache:
        db.cache_set(key, json.dumps(val))
    return val


def invalidate_cache(prefix=None):
    if prefix:
        with _mem_lock:
            for k in [k for k in _mem_cache if k.startswith(prefix)]:
                _mem_cache.pop(k)
        db.execute("DELETE FROM api_cache WHERE key LIKE ?", (prefix + "%",))
    else:
        with _mem_lock:
            _mem_cache.clear()
        db.execute("DELETE FROM api_cache")


# --------------------------------------------------------------------------
# App list (search index)
# --------------------------------------------------------------------------

def get_app_list():
    """Full {appid: name} index. Falls back to IStoreService when a key is set."""
    apps = _load_app_list()
    return apps


def _load_app_list():
    rows = db.q("SELECT appid, name FROM apps")
    return {r["appid"]: r["name"] for r in rows}


def refresh_app_list(force=False):
    """Sync the full app index. Valve retired the key-free GetAppList
    endpoint; a Steam Web API key (Settings UI) enables IStoreService.
    Without a key the index still grows from searches and the charts."""
    if not force and db.meta_get("applist_synced"):
        return False
    key = db.setting("steam_api_key")
    if not key:
        db.meta_set("applist_mode", "storesearch")
        return False
    try:
        url = (
            "https://api.steampowered.com/IStoreService/GetAppList/v1/"
            "?key=" + urllib.parse.quote(key) + "&max_results=50000"
        )
        data = http_get_json(url)
        items = (data.get("response") or {}).get("apps") or []
        if not items:
            return False
        rows = [(a["appid"], a.get("name", ""), "game") for a in items if a.get("name")]
        _upsert_apps(rows)
        db.meta_set("applist_synced", "1")
        db.meta_set("applist_synced_at", str(int(time.time())))
        db.meta_set("applist_mode", "keystore")
        return True
    except Exception as e:
        _log_error("applist", str(e))
        raise


def store_search(term, cc=None, ttl=3600):
    """Live search against the Steam store (public, key-free). Results are
    merged into the local apps index so search improves over time."""
    cc = (cc or db.setting("country") or "sk").lower()

    def fetch():
        return http_get_json(
            "https://store.steampowered.com/api/storesearch/"
            "?term=" + urllib.parse.quote(term) + "&cc=" + cc + "&l=english"
        )

    data = _cached_json("storesearch:%s:%s" % (term.lower(), cc), ttl, fetch)
    out = []
    rows = []
    for item in (data or {}).get("items") or []:
        appid = item.get("id") or item.get("appid")
        name = item.get("name", "")
        if not appid or not name:
            continue
        rows.append((appid, name))
        price = item.get("price")
        out.append({
            "appid": appid,
            "name": name,
            "tiny_image": item.get("tiny_image", ""),
            "metascore": item.get("metascore"),
            "price_final": price.get("final") if price else None,
            "price_initial": price.get("initial") if price else None,
            "currency": price.get("currency") if price else None,
        })
    if rows:
        _upsert_apps(rows)
    return out


def _upsert_apps(rows):
    chunk = 5000
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]
        if len(part[0]) == 3:
            db.executemany(
                "INSERT INTO apps(appid, name, type) VALUES(?,?,?) "
                "ON CONFLICT(appid) DO UPDATE SET name=excluded.name, "
                "type=COALESCE(excluded.type, apps.type)",
                part,
            )
        else:
            db.executemany(
                "INSERT INTO apps(appid, name) VALUES(?,?) "
                "ON CONFLICT(appid) DO UPDATE SET name=excluded.name",
                part,
            )


# --------------------------------------------------------------------------
# App details + prices
# --------------------------------------------------------------------------

DETAILS_TTL = 6 * 3600          # full details refresh
PRICE_TTL = 45 * 60             # price refresh for tracked/wishlisted games

DETAIL_FIELDS = (
    "basic,genres,categories,release_date,platforms,"
    "achievements,metadata,screenshots"
)


def _appdetails_url(appid, cc, filters=None):
    url = (
        "https://store.steampowered.com/api/appdetails?appids=" + str(appid)
        + "&cc=" + cc + "&l=english"
    )
    if filters:
        url += "&filters=" + filters
    return url


def _parse_details(appid, data, cc):
    node = (data or {}).get(str(appid))
    if not node or not node.get("success"):
        return None
    d = node.get("data") or {}

    release = d.get("release_date") or {}
    cats = [c.get("description") for c in (d.get("categories") or [])]
    genres = [g.get("description") for g in (d.get("genres") or [])]
    plats = d.get("platforms") or {}

    rating_pct = rating_label = None
    try:
        rev = get_review_summary(appid)
        rating_pct = rev.get("score")
        rating_label = rev.get("label")
        review_count = rev.get("total")
    except Exception:
        review_count = None

    langs = d.get("supported_languages", "") or ""
    lang_names = re.sub(r"<[^>]+>", "", langs).replace(", ", "|").split("|")

    price = d.get("price_overview")

    rec = {
        "appid": appid,
        "name": d.get("name", ""),
        "type": d.get("type", ""),
        "header_image": d.get("header_image", ""),
        "short_description": re.sub(r"<[^>]+>", "", d.get("short_description", "") or ""),
        "developers": d.get("developers", []),
        "publishers": d.get("publishers", []),
        "release_date": release.get("date", ""),
        "release_ts": release.get("t") or 0,
        "coming_soon": 1 if release.get("coming_soon") else 0,
        "genres": genres,
        "categories": cats,
        "platforms": {
            "windows": bool(plats.get("windows")),
            "mac": bool(plats.get("mac")),
            "linux": bool(plats.get("linux")),
        },
        "languages": lang_names[:60],
        "language_count": len(lang_names),
        "metacritic": (d.get("metacritic") or {}).get("score"),
        "rating_pct": rating_pct,
        "rating_label": rating_label,
        "review_count": review_count,
        "is_free": 1 if d.get("is_free") else 0,
        "price_final": (price or {}).get("final"),
        "price_initial": (price or {}).get("initial"),
        "discount_pct": (price or {}).get("discount_percent", 0),
        "currency": (price or {}).get("currency") or _currency_for_cc(cc),
        "cc": cc,
        "screenshots": [
            s.get("path_full") for s in (d.get("screenshots") or [])[:6]
        ],
        "updated_at": int(time.time()),
    }
    return rec


def _currency_for_cc(cc):
    return {
        "us": "USD", "gb": "GBP", "de": "EUR", "fr": "EUR", "it": "EUR",
        "es": "EUR", "sk": "EUR", "cz": "EUR", "pl": "EUR", "nl": "EUR",
        "at": "EUR", "be": "EUR", "pt": "EUR", "ie": "EUR", "fi": "EUR",
        "gr": "EUR", "hu": "EUR", "lt": "EUR", "lv": "EUR", "ee": "EUR",
        "si": "EUR", "hr": "EUR", "ru": "RUB", "tr": "TRY", "br": "BRL",
        "jp": "JPY", "kr": "KRW", "ca": "CAD", "au": "AUD", "in": "INR",
        "cn": "CNY", "ch": "CHF", "se": "SEK", "no": "NOK", "dk": "DKK",
        "ar": "ARS", "mx": "MXN", "ua": "UAH", "ph": "PHP", "th": "THB",
        "id": "IDR", "my": "MYR", "vn": "VND", "za": "ZAR", "kz": "KZT",
        "tw": "TWD", "hk": "HKD", "sg": "SGD", "nz": "NZD", "cl": "CLP",
        "pe": "PEN", "co": "COP", "ae": "AED", "il": "ILS", "qa": "QAR",
        "kw": "KWD", "sa": "SAR", "pk": "PKR", "bg": "EUR", "ro": "EUR",
        "cy": "EUR", "lu": "EUR", "mt": "EUR", "is": "EUR",
    }.get((cc or "sk").lower(), "USD")


def get_details(appid, cc=None, force=False):
    """Full details for one app, persisted in `details` and served from it."""
    cc = (cc or db.setting("country") or "sk").lower()
    row = db.q1("SELECT * FROM details WHERE appid=?", (appid,))
    fresh = row and (time.time() - row["updated_at"]) < DETAILS_TTL \
        and row["cc"] == cc
    if fresh and not force:
        return dict(row)
    try:
        data = _cached_json(
            "appdetails:%s:%s" % (appid, cc),
            DETAILS_TTL,
            lambda: http_get_json(_appdetails_url(appid, cc)),
        )
    except Exception as e:
        _log_error("appdetails", str(e))
        return dict(row) if row else None
    rec = _parse_details(appid, data, cc)
    if not rec:
        # mark as non-game / missing so we do not re-fetch constantly
        if row is None:
            db.execute(
                "INSERT INTO apps(appid, name, type, fetched_details) "
                "VALUES(?, COALESCE((SELECT name FROM apps WHERE appid=?), ''), 'missing', 1) "
                "ON CONFLICT(appid) DO UPDATE SET type='missing', fetched_details=1",
                (appid, appid),
            )
        return dict(row) if row else None
    _save_details(rec)
    return rec


def get_price_only(appid, cc):
    """Lightweight price check (used by the snapshot loop)."""
    cc = (cc or db.setting("country") or "sk").lower()
    data = _cached_json(
        "appprice:%s:%s" % (appid, cc),
        PRICE_TTL // 3,
        lambda: http_get_json(_appdetails_url(appid, cc, "price_overview,is_free")),
    )
    node = (data or {}).get(str(appid))
    if not node or not node.get("success"):
        return None
    d = node.get("data") or {}
    price = d.get("price_overview")
    return {
        "is_free": 1 if d.get("is_free") else 0,
        "price_final": (price or {}).get("final"),
        "price_initial": (price or {}).get("initial"),
        "discount_pct": (price or {}).get("discount_percent", 0),
        "currency": (price or {}).get("currency") or _currency_for_cc(cc),
    }


def _save_details(rec):
    db.execute(
        """INSERT INTO details(appid, name, type, header_image, short_description,
            developers, publishers, release_date, release_ts, coming_soon,
            genres, categories, platforms, languages, language_count,
            metacritic, rating_pct, rating_label, review_count, is_free,
            price_final, price_initial, discount_pct, currency, cc,
            screenshots, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(appid) DO UPDATE SET
            name=excluded.name, type=excluded.type,
            header_image=excluded.header_image,
            short_description=excluded.short_description,
            developers=excluded.developers, publishers=excluded.publishers,
            release_date=excluded.release_date, release_ts=excluded.release_ts,
            coming_soon=excluded.coming_soon, genres=excluded.genres,
            categories=excluded.categories, platforms=excluded.platforms,
            languages=excluded.languages, language_count=excluded.language_count,
            metacritic=excluded.metacritic, rating_pct=excluded.rating_pct,
            rating_label=excluded.rating_label, review_count=excluded.review_count,
            is_free=excluded.is_free, price_final=excluded.price_final,
            price_initial=excluded.price_initial, discount_pct=excluded.discount_pct,
            currency=excluded.currency, cc=excluded.cc,
            screenshots=excluded.screenshots, updated_at=excluded.updated_at""",
        (
            rec["appid"], rec["name"], rec["type"], rec["header_image"],
            rec["short_description"], json.dumps(rec["developers"]),
            json.dumps(rec["publishers"]), rec["release_date"], rec["release_ts"],
            rec["coming_soon"], json.dumps(rec["genres"]),
            json.dumps(rec["categories"]), json.dumps(rec["platforms"]),
            json.dumps(rec["languages"]), rec["language_count"],
            rec["metacritic"], rec["rating_pct"], rec["rating_label"],
            rec["review_count"], rec["is_free"], rec["price_final"],
            rec["price_initial"], rec["discount_pct"], rec["currency"],
            rec["cc"], json.dumps(rec["screenshots"]), rec["updated_at"],
        ),
    )
    db.execute(
        "INSERT INTO apps(appid, name, type, fetched_details) VALUES(?,?,?,1) "
        "ON CONFLICT(appid) DO UPDATE SET name=excluded.name, type=excluded.type, "
        "fetched_details=1",
        (rec["appid"], rec["name"], rec["type"]),
    )


def record_price_snapshot(appid, cc):
    """Fetch current price; store a history row when it changed. Returns
    (changed, price_dict)."""
    price = get_price_only(appid, cc)
    if price is None:
        return False, None
    last = db.q1(
        "SELECT price_final, discount_pct FROM price_history "
        "WHERE appid=? AND cc=? ORDER BY ts DESC LIMIT 1",
        (appid, cc),
    )
    changed = (
        last is None
        or last["price_final"] != price["price_final"]
        or last["discount_pct"] != price["discount_pct"]
    )
    if changed:
        db.execute(
            "INSERT INTO price_history(appid, cc, price_final, price_initial, "
            "discount_pct, currency, ts) VALUES(?,?,?,?,?,?,?)",
            (appid, cc, price["price_final"], price["price_initial"],
             price["discount_pct"], price["currency"], int(time.time())),
        )
    return changed, price


def get_regional_prices(appid, cc_list, ttl=6 * 3600):
    """Prices across many countries, cached per app in regional_prices."""
    result = {}
    for cc in cc_list:
        row = db.q1(
            "SELECT * FROM regional_prices WHERE appid=? AND cc=?", (appid, cc)
        )
        if row and (time.time() - row["ts"]) < ttl:
            result[cc] = dict(row)
            continue
        try:
            price = get_price_only(appid, cc)
        except Exception as e:
            _log_error("regional", str(e))
            continue
        if price is None:
            continue
        db.execute(
            "INSERT INTO regional_prices(appid, cc, price_final, price_initial, "
            "discount_pct, currency, ts) VALUES(?,?,?,?,?,?,?) "
            "ON CONFLICT(appid, cc) DO UPDATE SET price_final=excluded.price_final, "
            "price_initial=excluded.price_initial, discount_pct=excluded.discount_pct, "
            "currency=excluded.currency, ts=excluded.ts",
            (appid, cc, price["price_final"], price["price_initial"],
             price["discount_pct"], price["currency"], int(time.time())),
        )
        result[cc] = {
            "appid": appid, "cc": cc, "price_final": price["price_final"],
            "price_initial": price["price_initial"],
            "discount_pct": price["discount_pct"],
            "currency": price["currency"], "ts": int(time.time()),
        }
    return result


# --------------------------------------------------------------------------
# Players
# --------------------------------------------------------------------------

def get_current_players(appid):
    data = _cached_json(
        "ccu:%s" % appid, 120,
        lambda: http_get_json(
            "https://api.steampowered.com/ISteamUserStats/"
            "GetNumberOfCurrentPlayers/v1/?appid=" + str(appid)
        ),
    )
    resp = data.get("response") or {}
    return resp.get("player_count")


def record_player_snapshot(appid, source="api"):
    players = get_current_players(appid)
    if players is None:
        return None
    ts = int(time.time())
    db.execute(
        "INSERT INTO player_snapshots(appid, players, ts, source) VALUES(?,?,?,?)",
        (appid, players, ts, source),
    )
    day = time.strftime("%Y-%m-%d", time.gmtime(ts))
    db.execute(
        "INSERT INTO daily_players(appid, day, peak, last, source) "
        "VALUES(?,?,?,?,?) ON CONFLICT(appid, day) DO UPDATE SET "
        "peak=MAX(peak, excluded.peak), last=excluded.last",
        (appid, day, players, players, source),
    )
    return players


# --------------------------------------------------------------------------
# Charts (most played / trending)
# --------------------------------------------------------------------------

def get_most_played(ttl=600):
    """ISteamChartsService.GetMostPlayedGames. The endpoint exposes the
    current in-game peak (`peak_in_game`, effectively live CCU) and the
    rank history."""
    def fetch():
        data = http_get_json(
            "https://api.steampowered.com/ISteamChartsService/"
            "GetMostPlayedGames/v1/"
        )
        items = ((data.get("response") or {}).get("ranks")) or []
        out = []
        for it in items:
            out.append({
                "appid": it.get("appid"),
                "rank": it.get("rank"),
                "last_week_rank": it.get("last_week_rank"),
                "concurrent": it.get("peak_in_game"),
                "peak_today": None,
            })
        return out
    return _cached_json("mostplayed", ttl, fetch)


def get_trending(ttl=1800):
    """SteamSpy top100in2weeks: most played in the last 2 weeks."""
    def fetch():
        data = http_get_json(
            "https://steamspy.com/api.php?request=top100in2weeks", timeout=20
        )
        out = []
        for appid_s, info in (data or {}).items():
            try:
                out.append({
                    "appid": int(appid_s),
                    "name": info.get("name", ""),
                    "avg_2w": _to_int(info.get("average_2weeks")),
                    "median_2w": _to_int(info.get("median_2weeks")),
                    "avg_forever": _to_int(info.get("average_forever")),
                    "owners": _to_int(info.get("owners")),
                    "ccu_now": _to_int(info.get("ccu")),
                    "price": _to_int(info.get("price")),
                    "discount": _to_int(info.get("discount")),
                })
            except (ValueError, TypeError):
                continue
        out.sort(key=lambda x: x["ccu_now"] or 0, reverse=True)
        return out
    return _cached_json("trending", ttl, fetch)


def _to_int(v):
    m = re.search(r"\d+", str(v).replace(",", "")) if v else None
    return int(m.group()) if m else 0


def get_top_owned(ttl=24 * 3600):
    def fetch():
        return http_get_json("https://steamspy.com/api.php?request=top100owned",
                             timeout=20)
    return _cached_json("topowned", ttl, fetch)


def get_review_summary(appid, ttl=24 * 3600):
    def fetch():
        data = http_get_json(
            "https://store.steampowered.com/appreviews/%s"
            "?json=1&num_per_page=0&language=all&purchase_type=all" % appid,
            timeout=10,
        )
        q = data.get("query_summary") or {}
        total = q.get("total_reviews") or 0
        pos = q.get("total_positive") or 0
        score = int(round(pos * 100.0 / total)) if total else None
        return {
            "score": score,
            "label": q.get("review_score_desc"),
            "total": total,
            "positive": pos,
        }
    return _cached_json("reviews:%s" % appid, ttl, fetch)


# --------------------------------------------------------------------------
# steamcharts.com (public pages) - historical daily/monthly players, all-time
# peak. Best effort: if the page layout changes, we degrade to our own
# snapshot history without failing the request.
# --------------------------------------------------------------------------

_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
}


def _parse_month(s):
    try:
        m = re.match(r"([A-Za-z]+)\s+(\d{4})", s.strip())
        if not m:
            return None
        return "%s-%02d" % (m.group(2), _MONTHS[m.group(1).lower()])
    except (KeyError, AttributeError):
        return None


def fetch_steamcharts(appid, ttl=12 * 3600):
    """Daily peak players (public chart data) + monthly history table +
    all-time peak. Best effort: if the layout changes, we degrade to our
    own snapshot history without failing the request."""

    cache_key = "steamcharts:%s" % appid

    def fetch():
        daily = []
        try:
            data = http_get_json(
                "https://steamcharts.com/app/%s/chart-data.json" % appid,
                timeout=20,
            )
            for point in data or []:
                try:
                    ts_ms, players = point[0], point[1]
                    daily.append({
                        "date": time.strftime("%Y-%m-%d", time.gmtime(ts_ms / 1000.0)),
                        "peak": int(players),
                    })
                except (ValueError, TypeError, IndexError, OverflowError):
                    continue
        except Exception as e:
            _log_error("steamcharts-daily", str(e))

        monthly = []
        try:
            html = http_get(
                "https://steamcharts.com/app/%s" % appid, timeout=20
            ).decode("utf-8", "replace")
            rows = re.findall(
                r'<td class="month-cell[^"]*">(.*?)</td>\s*'
                r'<td[^>]*>\s*([\d.,]+)\s*</td>\s*'
                r'<td[^>]*>\s*([^<]*)</td>\s*'
                r'<td[^>]*>\s*([^<]*)</td>\s*'
                r'<td[^>]*>\s*([\d,]+)\s*</td>',
                html, re.S,
            )
            for month_html, avg, _gain, gain_pct, peak in rows:
                label = re.sub(r"<[^>]+>", "", month_html)
                label = re.sub(r"\s+", " ", label).strip()
                month = _parse_month(label)
                if not month:
                    continue
                pct = re.sub(r"[^\d.\-]", "", gain_pct)
                monthly.append({
                    "month": month,
                    "avg": int(float(avg.replace(",", ""))),
                    "gain_pct": float(pct) if pct not in ("", "-", ".") else None,
                    "peak": int(peak.replace(",", "")),
                })
        except Exception as e:
            _log_error("steamcharts-monthly", str(e))

        all_time_peak = max((d["peak"] for d in daily), default=None)
        all_time_month = max((m["peak"] for m in monthly), default=None)
        if all_time_month and (all_time_peak is None or all_time_month > all_time_peak):
            all_time_peak = all_time_month

        return {"daily": daily, "monthly": monthly, "all_time_peak": all_time_peak}

    try:
        result = _cached_json(cache_key, ttl, fetch)
    except Exception as e:
        _log_error("steamcharts", str(e))
        return None
    if not result or not (result.get("daily") or result.get("monthly")):
        return None

    if result.get("daily"):
        db.executemany(
            "INSERT INTO daily_players(appid, day, peak, source) VALUES(?,?,?,'steamcharts') "
            "ON CONFLICT(appid, day) DO UPDATE SET "
            "peak=MAX(peak, excluded.peak), source='steamcharts'",
            [(appid, d["date"], d["peak"]) for d in result["daily"]],
        )
    if result.get("monthly"):
        db.executemany(
            "INSERT INTO monthly_players(appid, month, avg_players, peak, gain_pct) "
            "VALUES(?,?,?,?,?) ON CONFLICT(appid, month) DO UPDATE SET "
            "avg_players=excluded.avg_players, peak=excluded.peak, "
            "gain_pct=excluded.gain_pct",
            [(appid, m["month"], m["avg"], m["peak"], m["gain_pct"])
             for m in result["monthly"]],
        )
    if result.get("all_time_peak"):
        db.execute(
            "INSERT INTO history_meta(appid, all_time_peak, source, updated_at) "
            "VALUES(?,?,?,?) ON CONFLICT(appid) DO UPDATE SET "
            "all_time_peak=excluded.all_time_peak, source=excluded.source, "
            "updated_at=excluded.updated_at",
            (appid, result["all_time_peak"], "steamcharts", int(time.time())),
        )
    return result
