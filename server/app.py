"""SteamIO HTTP server (stdlib only) and JSON API.

Run:  python3 server/app.py   (options: --port 8737 --host 127.0.0.1)
"""

import argparse
import csv
import io
import json
import mimetypes
import os
import re
import sys
import threading
import time
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import db            # noqa: E402
import scheduler     # noqa: E402
import steam_api     # noqa: E402

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(BASE_DIR, "web")

VERSION = "1.0.0"

# Country code -> (country name, currency). Default: Slovakia / EUR.
COUNTRIES = [
    ("sk", "Slovakia", "EUR"), ("cz", "Czech Republic", "EUR"),
    ("de", "Germany", "EUR"), ("at", "Austria", "EUR"),
    ("fr", "France", "EUR"), ("be", "Belgium", "EUR"),
    ("nl", "Netherlands", "EUR"), ("lu", "Luxembourg", "EUR"),
    ("it", "Italy", "EUR"), ("es", "Spain", "EUR"),
    ("pt", "Portugal", "EUR"), ("ie", "Ireland", "EUR"),
    ("gr", "Greece", "EUR"), ("fi", "Finland", "EUR"),
    ("ee", "Estonia", "EUR"), ("lv", "Latvia", "EUR"),
    ("lt", "Lithuania", "EUR"), ("si", "Slovenia", "EUR"),
    ("hr", "Croatia", "EUR"), ("hu", "Hungary", "HUF"),
    ("pl", "Poland", "PLN"), ("ro", "Romania", "RON"),
    ("bg", "Bulgaria", "EUR"), ("gb", "United Kingdom", "GBP"),
    ("us", "United States", "USD"), ("ca", "Canada", "CAD"),
    ("au", "Australia", "AUD"), ("nz", "New Zealand", "NZD"),
    ("jp", "Japan", "JPY"), ("kr", "South Korea", "KRW"),
    ("cn", "China", "CNY"), ("tw", "Taiwan", "TWD"),
    ("hk", "Hong Kong", "HKD"), ("sg", "Singapore", "SGD"),
    ("in", "India", "INR"), ("tr", "Turkey", "TRY"),
    ("ru", "Russia", "RUB"), ("ua", "Ukraine", "UAH"),
    ("br", "Brazil", "BRL"), ("mx", "Mexico", "MXN"),
    ("ar", "Argentina", "ARS"), ("cl", "Chile", "CLP"),
    ("co", "Colombia", "COP"), ("pe", "Peru", "PEN"),
    ("ch", "Switzerland", "CHF"), ("se", "Sweden", "SEK"),
    ("no", "Norway", "NOK"), ("dk", "Denmark", "DKK"),
    ("za", "South Africa", "ZAR"), ("ae", "UAE", "AED"),
    ("sa", "Saudi Arabia", "SAR"), ("il", "Israel", "ILS"),
    ("th", "Thailand", "THB"), ("ph", "Philippines", "PHP"),
    ("id", "Indonesia", "IDR"), ("my", "Malaysia", "MYR"),
    ("vn", "Vietnam", "VND"), ("kz", "Kazakhstan", "KZT"),
    ("pk", "Pakistan", "PKR"), ("qa", "Qatar", "QAR"),
]

REGIONAL_CC_LIST = [
    "sk", "cz", "de", "fr", "gb", "us", "pl", "hu", "tr", "ru", "br", "jp",
    "kr", "cn", "in", "ca", "au", "ch", "se", "no", "mx", "ar", "ua", "za",
]

# Categories of interest for Steam Deck compatibility
DECK_MAP = {
    "steam deck verified": "verified",
    "steam deck playable": "playable",
}


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# --------------------------------------------------------------------------
# Data shaping helpers
# --------------------------------------------------------------------------

def details_row_to_dict(row):
    if row is None:
        return None
    d = dict(row)
    for k in ("developers", "publishers", "genres", "categories",
              "platforms", "languages", "screenshots"):
        try:
            d[k] = json.loads(d[k]) if d.get(k) else ([] if k != "platforms" else {})
        except (ValueError, TypeError):
            d[k] = [] if k != "platforms" else {}
    return d


def card_from_row(r):
    return {
        "appid": r["appid"],
        "name": r["name"] or "?",
        "header_image": r["header_image"],
        "type": r["type"],
        "is_free": r["is_free"],
        "price_final": r["price_final"],
        "price_initial": r["price_initial"],
        "discount_pct": r["discount_pct"],
        "currency": r["currency"],
        "release_date": r["release_date"],
        "release_ts": r["release_ts"],
        "rating_pct": r["rating_pct"],
        "rating_label": r["rating_label"],
        "review_count": r["review_count"],
        "genres": (json.loads(r["genres"]) if r["genres"] else [])
        if isinstance(r["genres"], str) else (r["genres"] or []),
        "coming_soon": r["coming_soon"],
    }


CATALOG_SELECT = (
    "SELECT d.*, a.name AS list_name FROM details d "
    "LEFT JOIN apps a ON a.appid = d.appid "
)


def get_card(appid):
    r = db.q1(CATALOG_SELECT + "WHERE d.appid=?", (appid,))
    return card_from_row(r) if r else None


def game_payload(appid, cc):
    d = steam_api.get_details(appid, cc=cc)
    if not d:
        row = db.q1(CATALOG_SELECT + "WHERE d.appid=?", (appid,))
        if row:
            d = details_row_to_dict(row)
        else:
            name = db.q1("SELECT name FROM apps WHERE appid=?", (appid,))
            if not name:
                raise ApiError(404, "Unknown App ID %s" % appid)
            d = {"appid": appid, "name": name["name"], "type": "?"}

    now_players = None
    try:
        now_players = steam_api.get_current_players(appid)
    except Exception:
        pass

    hist = db.q1(
        "SELECT all_time_peak, all_time_peak_ts FROM history_meta WHERE appid=?",
        (appid,),
    )
    peak_today = None
    last_week_rank = None
    try:
        for g in steam_api.get_most_played():
            if g["appid"] == appid:
                peak_today = g.get("peak_today") or g.get("concurrent")
                last_week_rank = g.get("last_week_rank")
                break
    except Exception:
        pass

    low = db.q1(
        "SELECT MIN(price_final) AS low, COUNT(*) AS n, MIN(ts) AS first_ts "
        "FROM price_history WHERE appid=? AND cc=? AND price_final IS NOT NULL",
        (appid, cc),
    )
    snapshots = db.q1(
        "SELECT COUNT(*) AS n FROM player_snapshots WHERE appid=?", (appid,)
    )

    deck = None
    for c in (d.get("categories") or []):
        key = (c or "").strip().lower()
        if key in DECK_MAP:
            deck = DECK_MAP[key]
            break

    return {
        "details": d,
        "current_players": now_players,
        "peak_today": peak_today,
        "last_week_rank": last_week_rank,
        "all_time_peak": hist["all_time_peak"] if hist else None,
        "recorded_low": low["low"] if low and low["n"] else None,
        "recorded_since": low["first_ts"] if low and low["n"] else None,
        "recorded_count": low["n"] if low else 0,
        "snapshots_count": snapshots["n"] if snapshots else 0,
        "deck": deck,
    }


def players_series(appid, rng):
    now = int(time.time())
    out = {"range": rng, "series": [], "daily": [], "monthly": []}
    if rng == "24h":
        rows = db.q(
            "SELECT ts, players FROM player_snapshots "
            "WHERE appid=? AND ts > ? ORDER BY ts",
            (appid, now - 24 * 3600),
        )
        out["series"] = [{"t": r["ts"], "v": r["players"]} for r in rows]
    elif rng == "7d":
        rows = db.q(
            "SELECT day, peak FROM daily_players WHERE appid=? "
            "AND day >= date(?, 'unixepoch', '-7 days') ORDER BY day",
            (appid, now),
        )
        out["daily"] = [{"t": r["day"], "v": r["peak"]} for r in rows]
    elif rng == "30d":
        rows = db.q(
            "SELECT day, peak FROM daily_players WHERE appid=? "
            "AND day >= date(?, 'unixepoch', '-30 days') ORDER BY day",
            (appid, now),
        )
        out["daily"] = [{"t": r["day"], "v": r["peak"]} for r in rows]
    else:  # all
        rows = db.q(
            "SELECT day, peak FROM daily_players WHERE appid=? ORDER BY day",
            (appid,),
        )
        out["daily"] = [{"t": r["day"], "v": r["peak"]} for r in rows]
        monthly = db.q(
            "SELECT month, avg_players, peak FROM monthly_players "
            "WHERE appid=? ORDER BY month", (appid,),
        )
        out["monthly"] = [
            {"t": m["month"], "avg": m["avg_players"], "peak": m["peak"]}
            for m in monthly
        ]
    return out


def price_series(appid, cc):
    rows = db.q(
        "SELECT ts, price_final, price_initial, discount_pct, currency "
        "FROM price_history WHERE appid=? AND cc=? ORDER BY ts",
        (appid, cc),
    )
    return [
        {"t": r["ts"], "final": r["price_final"], "initial": r["price_initial"],
         "discount": r["discount_pct"], "currency": r["currency"]}
        for r in rows
    ]


# --------------------------------------------------------------------------
# Catalog browse with filters
# --------------------------------------------------------------------------

def browse_games(args):
    where = ["d.type = 'game'"]
    params = []
    f = args.get("filter", "all")

    if f == "free":
        where.append("d.is_free = 1")
    elif f == "paid":
        where.append("d.is_free = 0 AND d.price_final IS NOT NULL")
    elif f == "discount":
        where.append("d.discount_pct > 0")
    elif f == "early_access":
        where.append("d.categories LIKE '%Early Access%'")
    elif f == "released":
        where.append("d.coming_soon = 0 AND d.release_ts > 0")

    try:
        maxp = args.get("max_price")
        if maxp:
            where.append("d.price_final <= ?")
            params.append(int(maxp))
    except ValueError:
        pass

    if args.get("platform") in ("windows", "mac", "linux"):
        where.append(
            "EXTRACT JSON ?" if False else
            "json_extract(d.platforms, '$." + args["platform"] + "') = 1"
        )
    if args.get("genre"):
        where.append("d.genres LIKE ?")
        params.append("%" + args["genre"] + "%")
    if args.get("q"):
        where.append("(d.name LIKE ? OR a.name LIKE ?)")
        params += ["%" + args["q"] + "%", "%" + args["q"] + "%"]

    order = {
        "discount": "d.discount_pct DESC, d.rating_pct DESC",
        "rating": "d.rating_pct DESC, d.review_count DESC",
        "release": "d.release_ts DESC",
        "price_asc": "d.price_final ASC",
        "price_desc": "d.price_final DESC",
        "name": "d.name COLLATE NOCASE ASC",
    }.get(args.get("sort", "discount"), "d.discount_pct DESC, d.rating_pct DESC")

    try:
        limit = min(100, max(10, int(args.get("limit", "50"))))
    except ValueError:
        limit = 50
    try:
        offset = max(0, int(args.get("offset", "0")))
    except ValueError:
        offset = 0

    wsql = " AND ".join(where)
    total = db.q1(
        "SELECT COUNT(*) c FROM details d LEFT JOIN apps a ON a.appid=d.appid "
        "WHERE " + wsql, params
    )["c"]
    rows = db.q(
        CATALOG_SELECT + "WHERE " + wsql + " ORDER BY " + order +
        " LIMIT ? OFFSET ?",
        params + [limit, offset],
    )
    return {
        "total": total, "limit": limit, "offset": offset,
        "games": [card_from_row(r) for r in rows],
    }


# --------------------------------------------------------------------------
# HTTP handler
# --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SteamIO/" + VERSION

    def log_message(self, fmt, *args):
        pass

    # -- helpers ----------------------------------------------------------

    def _send(self, status, body, ctype="application/json; charset=utf-8",
              extra=None):
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, obj, status=200):
        self._send(status, json.dumps(obj, ensure_ascii=False))

    def _error(self, status, message):
        self._json({"error": message}, status)

    def _args(self):
        parsed = urllib.parse.urlparse(self.path)
        return parsed.path, {
            k: v[0] for k, v in
            urllib.parse.parse_qs(parsed.query, keep_blank_values=True).items()
        }

    def _body_json(self):
        try:
            length = int(self.headers.get("Content-Length", 0) or 0)
            if not length:
                return {}
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, json.JSONDecodeError):
            return {}

    # -- routing ----------------------------------------------------------

    def do_GET(self):
        path, args = self._args()
        try:
            if path.startswith("/api/"):
                self._route_api(path, args)
            else:
                self._route_static(path)
        except ApiError as e:
            self._error(e.status, e.message)
        except Exception:
            traceback.print_exc()
            self._error(500, "Internal error: %s"
                        % sys.exc_info()[1].__class__.__name__)

    def do_POST(self):
        path, args = self._args()
        try:
            self._route_api_post(path, self._body_json(), args)
        except ApiError as e:
            self._error(e.status, e.message)
        except Exception:
            traceback.print_exc()
            self._error(500, "Internal error: %s"
                        % sys.exc_info()[1].__class__.__name__)

    def do_DELETE(self):
        path, _ = self._args()
        try:
            m = re.match(r"^/api/(wishlist|track)/(\d+)$", path)
            if m:
                table, appid = m.group(1), int(m.group(2))
                db.execute("DELETE FROM %s WHERE appid=?" % table, (appid,))
                self._json({"ok": True})
                return
            self._error(404, "Not found")
        except ApiError as e:
            self._error(e.status, e.message)

    # -- API GET routes ----------------------------------------------------

    def _route_api(self, path, args):
        cc = (args.get("cc") or db.setting("country") or "sk").lower()

        if path == "/api/status":
            self._json(self._status_payload())
            return

        if path == "/api/countries":
            self._json({"countries": COUNTRIES})
            return

        if path == "/api/search" or path == "/api/autocomplete":
            qs = (args.get("q") or "").strip()
            if len(qs) < 2:
                self._json({"results": []})
                return
            like = "%" + qs + "%"
            rows = db.q(
                "SELECT a.appid, a.name, a.type, d.header_image, d.price_final, "
                "d.price_initial, d.discount_pct, d.currency, d.is_free, "
                "d.release_date, d.rating_pct "
                "FROM apps a LEFT JOIN details d ON d.appid=a.appid "
                "WHERE a.name LIKE ? AND a.type != 'missing' "
                "ORDER BY (d.appid IS NOT NULL) DESC, a.name COLLATE NOCASE "
                "LIMIT ?",
                (like, min(50, int(args.get("limit", 25)) if
                           (args.get("limit") or "").isdigit() else 25)),
            )
            results = {}
            for r in rows:
                results[r["appid"]] = {
                    "appid": r["appid"], "name": r["name"], "type": r["type"],
                    "header_image": r["header_image"],
                    "price_final": r["price_final"],
                    "price_initial": r["price_initial"],
                    "discount_pct": r["discount_pct"],
                    "currency": r["currency"],
                    "is_free": r["is_free"],
                    "release_date": r["release_date"],
                    "rating_pct": r["rating_pct"],
                    "in_catalog": r["header_image"] is not None,
                }
            # Live store search (key-free, public) merged in and indexed
            try:
                for item in steam_api.store_search(qs, cc)[:15]:
                    if item["appid"] not in results:
                        results[item["appid"]] = {
                            "appid": item["appid"], "name": item["name"],
                            "type": "app",
                            "header_image": item.get("tiny_image") or None,
                            "price_final": item.get("price_final"),
                            "price_initial": item.get("price_initial"),
                            "discount_pct": 0,
                            "currency": item.get("currency"),
                            "is_free": 0,
                            "release_date": None,
                            "rating_pct": None,
                            "in_catalog": False,
                        }
            except Exception:
                pass
            ordered = sorted(
                results.values(),
                key=lambda x: (not x["in_catalog"],
                               (x["name"] or "").lower()),
            )[: int(args.get("limit", 25)) if
              (args.get("limit") or "").isdigit() else 25]
            self._json({"results": ordered})
            return

        m = re.match(r"^/api/game/(\d+)$", path)
        if m:
            appid = int(m.group(1))
            self._json(game_payload(appid, cc))
            return

        m = re.match(r"^/api/game/(\d+)/players$", path)
        if m:
            self._json(players_series(int(m.group(1)),
                                      args.get("range", "all")))
            return

        m = re.match(r"^/api/game/(\d+)/prices$", path)
        if m:
            appid = int(m.group(1))
            self._json({
                "appid": appid, "cc": cc,
                "series": price_series(appid, cc),
            })
            return

        m = re.match(r"^/api/game/(\d+)/regions$", path)
        if m:
            appid = int(m.group(1))
            prices = steam_api.get_regional_prices(appid, REGIONAL_CC_LIST)
            home_cc = cc
            home = prices.get(home_cc)
            base = (home or {}).get("price_final")
            items = []
            for k, v in prices.items():
                item = dict(v)
                item["country"] = next(
                    (c[1] for c in COUNTRIES if c[0] == k), k.upper())
                item["rel_pct"] = (
                    round((v["price_final"] - base) * 100.0 / base, 1)
                    if base and v["price_final"] is not None else None
                )
                items.append(item)
            items.sort(key=lambda x: x["price_final"] if
                       x["price_final"] is not None else 1 << 30)
            self._json({"appid": appid, "home_cc": home_cc, "regions": items})
            return

        m = re.match(r"^/api/game/(\d+)/news$", path)
        if m:
            appid = m.group(1)
            data = steam_api._cached_json(
                "news:%s" % appid, 3600,
                lambda: steam_api.http_get_json(
                    "https://api.steampowered.com/ISteamNews/GetNewsForApp/"
                    "v2/?appid=%s&count=10&maxlength=400" % appid, timeout=10),
            )
            items = [
                {"title": n.get("title"), "url": n.get("url"),
                 "date": n.get("date"), "feed": n.get("feedlabel"),
                 "contents": (n.get("contents") or "")[:500]}
                for n in ((data.get("appnews") or {}).get("newsitems") or [])
            ]
            self._json({"appid": appid, "news": items})
            return

        m = re.match(r"^/api/game/(\d+)/refresh$", path)
        if m:
            appid = int(m.group(1))
            steam_api.invalidate_cache("appdetails:%s" % appid)
            steam_api.invalidate_cache("appprice:%s" % appid)
            steam_api.invalidate_cache("steamcharts:%s" % appid)
            d = steam_api.get_details(appid, cc=cc, force=True)
            steam_api.record_player_snapshot(appid)
            steam_api.fetch_steamcharts(appid)
            self._json({"ok": bool(d)})
            return

        m = re.match(r"^/api/game/(\d+)/history$", path)
        if m:
            appid = int(m.group(1))
            result = steam_api.fetch_steamcharts(appid)
            merged = players_series(appid, "all")
            hist = db.q1(
                "SELECT all_time_peak FROM history_meta WHERE appid=?",
                (appid,),
            )
            self._json({
                "appid": appid,
                "steamcharts_available": bool(result),
                "all_time_peak": hist["all_time_peak"] if hist else None,
                "daily": merged["daily"],
                "monthly": merged["monthly"],
            })
            return

        if path == "/api/games":
            self._json(browse_games(args))
            return

        if path == "/api/mostplayed":
            games = steam_api.get_most_played()
            enriched = []
            for g in games:
                card = get_card(g["appid"])
                item = dict(g)
                if card:
                    item.update({k: card[k] for k in
                                 ("name", "header_image", "price_final",
                                  "price_initial", "discount_pct", "currency",
                                  "is_free", "rating_pct")})
                enriched.append(item)
            self._json({"games": enriched, "updated": db.meta_get(
                "last_snapshot_loop")})
            return

        if path == "/api/trending":
            games = steam_api.get_trending()
            enriched = []
            for g in games:
                card = get_card(g["appid"])
                item = dict(g)
                if card:
                    item.update({k: card[k] for k in
                                 ("name", "header_image", "price_final",
                                  "price_initial", "discount_pct", "currency",
                                  "is_free", "rating_pct")})
                enriched.append(item)
            self._json({"games": enriched})
            return

        if path == "/api/discounts":
            rows = db.q(
                CATALOG_SELECT + "WHERE d.discount_pct > 0 AND d.type='game' "
                "ORDER BY d.discount_pct DESC, d.rating_pct DESC LIMIT 60"
            )
            self._json({"games": [card_from_row(r) for r in rows]})
            return

        if path == "/api/approaching-lows":
            rows = db.q(
                """SELECT d.*, a.name AS list_name FROM details d
                   JOIN (SELECT appid, MIN(price_final) AS low
                         FROM price_history WHERE cc=? GROUP BY appid) l
                     ON l.appid = d.appid
                   LEFT JOIN apps a ON a.appid = d.appid
                   WHERE d.discount_pct > 0 AND d.price_final IS NOT NULL
                     AND d.price_final <= l.low * 1.05
                   ORDER BY d.discount_pct DESC LIMIT 40""",
                (cc,),
            )
            self._json({"games": [card_from_row(r) for r in rows]})
            return

        if path == "/api/price-changes":
            rows = db.q(
                """SELECT p.appid, p.ts, p.price_final, p.price_initial,
                          p.discount_pct, p.currency,
                          COALESCE(d.name, a.name) AS name, d.header_image
                   FROM price_history p
                   LEFT JOIN details d ON d.appid=p.appid
                   LEFT JOIN apps a ON a.appid=p.appid
                   WHERE p.cc=? ORDER BY p.ts DESC LIMIT 100""",
                (cc,),
            )
            self._json({"changes": [dict(r) for r in rows]})
            return

        if path == "/api/wishlist":
            rows = db.q(
                """SELECT w.appid, w.added_at, w.target_price,
                          COALESCE(d.name, w.name, a.name) AS name,
                          d.header_image, d.price_final, d.price_initial,
                          d.discount_pct, d.currency, d.is_free,
                          d.release_date, d.rating_pct
                   FROM wishlist w
                   LEFT JOIN details d ON d.appid=w.appid
                   LEFT JOIN apps a ON a.appid=w.appid
                   ORDER BY w.added_at DESC"""
            )
            self._json({"wishlist": [dict(r) for r in rows]})
            return

        if path == "/api/tracked":
            rows = db.q(
                """SELECT t.appid, t.added_at, COALESCE(d.name, a.name) AS name,
                          d.header_image
                   FROM tracked t
                   LEFT JOIN details d ON d.appid=t.appid
                   LEFT JOIN apps a ON a.appid=t.appid
                   ORDER BY t.added_at DESC"""
            )
            self._json({"tracked": [dict(r) for r in rows]})
            return

        if path == "/api/notifications":
            rows = db.q(
                "SELECT * FROM notifications ORDER BY ts DESC LIMIT 50"
            )
            unread = db.q1(
                "SELECT COUNT(*) c FROM notifications WHERE read=0")["c"]
            self._json({"notifications": [dict(r) for r in rows],
                        "unread": unread})
            return

        if path == "/api/dashboard":
            most = []
            try:
                for g in steam_api.get_most_played()[:12]:
                    card = get_card(g["appid"])
                    if card:
                        g.update({k: card[k] for k in
                                  ("name", "header_image", "discount_pct",
                                   "price_final", "currency", "is_free")})
                        most.append(g)
            except Exception:
                pass
            discounts = db.q(
                CATALOG_SELECT + "WHERE d.discount_pct >= 25 AND d.type='game' "
                "ORDER BY d.discount_pct DESC LIMIT 8"
            )
            recent = db.q(
                "SELECT * FROM recently_viewed ORDER BY ts DESC LIMIT 8"
            )
            wl_changes = db.q(
                """SELECT p.appid, p.price_final, p.discount_pct, p.currency,
                          p.ts, COALESCE(d.name, w.name) AS name, d.header_image
                   FROM wishlist w
                   JOIN price_history p ON p.appid=w.appid AND p.cc=?
                   LEFT JOIN details d ON d.appid=w.appid
                   WHERE p.id IN (SELECT MAX(id) FROM price_history
                                  WHERE cc=? GROUP BY appid)
                   ORDER BY p.ts DESC LIMIT 8""",
                (cc, cc),
            )
            counts = {
                "apps": db.q1("SELECT COUNT(*) c FROM apps")["c"],
                "catalog": db.q1("SELECT COUNT(*) c FROM details")["c"],
                "price_points": db.q1(
                    "SELECT COUNT(*) c FROM price_history")["c"],
                "player_points": db.q1(
                    "SELECT COUNT(*) c FROM player_snapshots")["c"],
                "wishlist": db.q1("SELECT COUNT(*) c FROM wishlist")["c"],
                "tracked": db.q1("SELECT COUNT(*) c FROM tracked")["c"],
            }
            self._json({
                "most_played": most,
                "discounts": [card_from_row(r) for r in discounts],
                "recently_viewed": [dict(r) for r in recent],
                "wishlist_changes": [dict(r) for r in wl_changes],
                "counts": counts,
                "setup_done": bool(db.setting("setup_done")),
            })
            return

        if path == "/api/settings":
            key = db.setting("steam_api_key")
            self._json({
                "country": db.setting("country", "sk"),
                "currency": db.setting("currency", "EUR"),
                "theme": db.setting("theme", "dark"),
                "snapshot_interval": db.setting("snapshot_interval", "3600"),
                "steam_api_key_set": bool(key),
                "steam_api_key": ("*" * 8 + key[-4:]) if key else "",
                "api_key_url": steam_api.API_KEY_URL,
                "setup_done": bool(db.setting("setup_done")),
            })
            return

        if path == "/api/chart-compare":
            appids = [int(a) for a in
                      (args.get("appids") or "").split(",") if a.strip()
                      .isdigit()]
            ranges = {}
            for appid in appids[:4]:
                ranges[str(appid)] = players_series(appid,
                                                    args.get("range", "all"))
            self._json({"ranges": ranges})
            return

        if path == "/api/export/csv":
            dataset = args.get("dataset", "players")
            appid = int(args["appid"]) if args.get("appid", "").isdigit() \
                else None
            rows = scheduler.export_rows(dataset, appid)
            if rows is None or not rows:
                buf = io.StringIO()
                buf.write("no data yet\n")
                out = buf.getvalue().encode("utf-8")
            else:
                buf = io.StringIO()
                w = csv.writer(buf)
                w.writerow(rows[0].keys())
                for r in rows:
                    w.writerow([r[k] for k in r.keys()])
                out = buf.getvalue().encode("utf-8")
            self._send(200, out, "text/csv; charset=utf-8", {
                "Content-Disposition":
                    'attachment; filename="steamio-%s%s.csv"'
                    % (dataset, ("-" + str(appid)) if appid else ""),
            })
            return

        self._error(404, "Unknown endpoint: %s" % path)

    # -- API POST routes -----------------------------------------------------

    def _route_api_post(self, path, body, args):
        if path == "/api/settings":
            allowed = ("country", "theme", "snapshot_interval")
            for k in allowed:
                if k in body:
                    db.set_setting(k, body[k])
            if "steam_api_key" in body:
                db.set_setting("steam_api_key", body["steam_api_key"].strip())
            if "currency" in body:
                db.set_setting("currency", body["currency"])
            elif "country" in body:
                cur = next((c[2] for c in COUNTRIES if c[0] == body["country"]),
                           "EUR")
                db.set_setting("currency", cur)
            if body.get("setup_done"):
                db.set_setting("setup_done", "1")
            self._json({"ok": True})
            return

        m = re.match(r"^/api/wishlist$", path)
        if m:
            appid = int(body.get("appid") or 0)
            if not appid:
                raise ApiError(400, "appid required")
            name = (steam_api.get_details(appid) or {}).get("name") or \
                (db.q1("SELECT name FROM apps WHERE appid=?", (appid,))
                 or {"name": None})["name"]
            target = body.get("target_price")
            db.execute(
                "INSERT INTO wishlist(appid, added_at, target_price, name) "
                "VALUES(?,?,?,?) ON CONFLICT(appid) DO UPDATE SET "
                "target_price=excluded.target_price",
                (appid, int(time.time()), target, name),
            )
            self._json({"ok": True})
            return

        m = re.match(r"^/api/track/(\d+)$", path)
        if m:
            appid = int(m.group(1))
            db.execute(
                "INSERT INTO tracked(appid, added_at) VALUES(?,?) "
                "ON CONFLICT(appid) DO NOTHING",
                (appid, int(time.time())),
            )
            self._json({"ok": True})
            return

        if path == "/api/notifications/read":
            db.execute("UPDATE notifications SET read=1 WHERE read=0")
            self._json({"ok": True})
            return

        m = re.match(r"^/api/appviewed/(\d+)$", path)
        if m:
            appid = int(m.group(1))
            name = (db.q1("SELECT name FROM apps WHERE appid=?", (appid,))
                    or {"name": None})["name"] or body.get("name")
            db.execute(
                "INSERT INTO recently_viewed(appid, name, ts) VALUES(?,?,?) "
                "ON CONFLICT(appid) DO UPDATE SET ts=excluded.ts, "
                "name=COALESCE(excluded.name, recently_viewed.name)",
                (appid, name, int(time.time())),
            )
            cc = (db.setting("country") or "sk").lower()
            try:
                steam_api.record_price_snapshot(appid, cc)
            except Exception:
                pass
            try:
                steam_api.record_player_snapshot(appid)
            except Exception:
                pass
            self._json({"ok": True})
            return

        if path == "/api/cache/clear":
            steam_api.invalidate_cache()
            self._json({"ok": True})
            return

        if path == "/api/sync/applist":
            def work():
                try:
                    steam_api.refresh_app_list(force=True)
                except Exception:
                    traceback.print_exc()
            threading.Thread(target=work, daemon=True).start()
            self._json({"ok": True, "started": True})
            return

        if path == "/api/refresh/all":
            def work():
                try:
                    scheduler._charts_refresh_job()
                except Exception:
                    traceback.print_exc()
            threading.Thread(target=work, daemon=True).start()
            self._json({"ok": True, "started": True})
            return

        self._error(404, "Unknown endpoint: %s" % path)

    # -- status ------------------------------------------------------------

    def _status_payload(self):
        counts = {
            "apps": db.q1("SELECT COUNT(*) c FROM apps")["c"],
            "catalog": db.q1("SELECT COUNT(*) c FROM details")["c"],
            "price_points": db.q1("SELECT COUNT(*) c FROM price_history")["c"],
            "player_points": db.q1(
                "SELECT COUNT(*) c FROM player_snapshots")["c"],
        }
        return {
            "version": VERSION,
            "uptime_s": int(time.time() - START_TIME),
            "db_bytes": db.db_size_bytes(),
            "db_version": db.SCHEMA_VERSION,
            "counts": counts,
            "scheduler": scheduler.get_status(),
            "api": steam_api.get_stats(),
            "country": db.setting("country", "sk"),
            "currency": db.setting("currency", "EUR"),
            "applist_synced": bool(db.meta_get("applist_synced")),
            "applist_synced_at": db.meta_get("applist_synced_at"),
        }

    # -- static files --------------------------------------------------------

    def _route_static(self, path):
        if path == "/":
            path = "/index.html"
        safe = os.path.normpath(path).replace("\\", "/").lstrip("/")
        if safe.startswith("..") or "/../" in safe:
            self._error(403, "Forbidden")
            return
        full = os.path.join(WEB_DIR, safe)
        if not os.path.isfile(full):
            full = os.path.join(WEB_DIR, "index.html")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, ctype)


START_TIME = time.time()


def main():
    ap = argparse.ArgumentParser(description="SteamIO server")
    ap.add_argument("--port", type=int,
                    default=int(os.environ.get("STEAMIO_PORT", 8737)))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-browser", action="store_true")
    ns = ap.parse_args()

    db.migrate()
    scheduler.start()

    server = ThreadingHTTPServer((ns.host, ns.port), Handler)
    url = "http://%s:%d" % (ns.host, ns.port)
    print("SteamIO v%s" % VERSION)
    print("Serving on %s" % url)
    print("Data directory: %s" % db.DATA_DIR)
    print("Press Ctrl+C to stop.")

    if not ns.no_browser:
        threading.Thread(
            target=_open_browser_later, args=(url,), daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        scheduler.stop()
        server.server_close()


def _open_browser_later(url):
    import webbrowser
    time.sleep(1.2)
    try:
        webbrowser.open(url)
    except Exception:
        pass


if __name__ == "__main__":
    main()
