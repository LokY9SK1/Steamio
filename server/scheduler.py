"""Background data refresh.

Everything runs on daemon threads with a shared stop event:
  - app index sync (once, on first start)
  - catalog seeding (most played / trending / top owned -> details queue)
  - details queue worker (rate-limited appdetails fetches)
  - 5-minute charts refresh (most played / trending caches)
  - hourly snapshot loop (prices + players for tracked, wishlist, top games)
  - price-alert checking for wishlist targets
"""

import json
import queue
import threading
import time
import traceback

import db
import steam_api

stop_event = threading.Event()
threads = []

status = {
    "started_at": None,
    "last_seed": None,
    "last_snapshot_loop": None,
    "details_queue": 0,
    "seeding": False,
}


def start():
    stop_event.clear()
    jobs = [
        ("app-index", _app_index_job, 0),
        ("charts-refresh", _charts_refresh_job, 20),
        ("details-worker", _details_worker_job, 2),
        ("snapshot-loop", _snapshot_job, 90),
    ]
    for name, fn, delay in jobs:
        t = threading.Thread(target=_wrap, args=(name, fn, delay),
                             name="steamio-" + name, daemon=True)
        t.start()
        threads.append(t)
    status["started_at"] = int(time.time())


def stop():
    stop_event.set()


def _wrap(name, fn, initial_delay):
    if initial_delay:
        stop_event.wait(initial_delay)
    while not stop_event.is_set():
        try:
            fn()
        except Exception:
            traceback.print_exc()
        stop_event.wait(_interval_for(name))


_INTERVALS_DEFAULT = {
    "app-index": 24 * 3600,
    "charts-refresh": 300,
    "details-worker": 2,
}


def _interval_for(name):
    if name == "snapshot-loop":
        try:
            return max(300, int(db.setting("snapshot_interval", "3600")))
        except (TypeError, ValueError):
            return 3600
    return _INTERVALS_DEFAULT.get(name, 3600)

# --------------------------------------------------------------------------
# Jobs
# --------------------------------------------------------------------------

def _app_index_job():
    if db.meta_get("applist_synced") and db.q1("SELECT 1 FROM apps LIMIT 1"):
        return
    count_before = db.q1("SELECT COUNT(*) c FROM apps")["c"]
    if count_before > 10000:
        return
    steam_api.refresh_app_list()
    count = db.q1("SELECT COUNT(*) c FROM apps")["c"]
    db.meta_set("applist_count", str(count))


_seed_queue = queue.Queue()
_details_done = {}


def enqueue_details(appids):
    added = 0
    for appid in appids:
        appid = int(appid)
        if _details_done.get(appid) or db.q1(
            "SELECT 1 FROM details WHERE appid=?", (appid,)
        ):
            _details_done[appid] = True
            continue
        _details_done[appid] = True
        _seed_queue.put(appid)
        added += 1
    status["details_queue"] = _seed_queue.qsize()
    return added


def _details_worker_job():
    try:
        appid = _seed_queue.get_nowait()
    except queue.Empty:
        return
    try:
        steam_api.get_details(appid)
    except Exception as e:
        steam_api._log_error("details-worker", str(e))
    status["details_queue"] = _seed_queue.qsize()


def _charts_refresh_job():
    status["seeding"] = True
    try:
        most = steam_api.get_most_played()
        appids = [g["appid"] for g in most if g.get("appid")]
        try:
            trend = steam_api.get_trending()
            appids += [g["appid"] for g in trend if g.get("appid")]
        except Exception:
            pass
        try:
            owned = steam_api.get_top_owned()
            if isinstance(owned, dict):
                appids += [int(k) for k in owned.keys() if str(k).isdigit()]
        except Exception:
            pass
        enqueue_details(appids)
        status["last_seed"] = int(time.time())
    finally:
        status["seeding"] = False


def _snapshot_job():
    cc = (db.setting("country") or "sk").lower()
    appids = set()

    for r in db.q("SELECT appid FROM wishlist"):
        appids.add(r["appid"])
    for r in db.q("SELECT appid FROM tracked"):
        appids.add(r["appid"])
    try:
        most = steam_api.get_most_played()
        for g in most[:60]:
            if g.get("appid"):
                appids.add(g["appid"])
    except Exception:
        pass

    price_changed = []
    players_recorded = 0
    for appid in appids:
        if stop_event.is_set():
            break
        try:
            changed, _ = steam_api.record_price_snapshot(appid, cc)
            if changed:
                price_changed.append(appid)
        except Exception:
            pass
        try:
            if steam_api.record_player_snapshot(appid):
                players_recorded += 1
        except Exception:
            pass
        steam_api._bucket.take()

    _check_price_alerts(price_changed)
    status["last_snapshot_loop"] = int(time.time())
    db.meta_set("last_snapshot_loop", str(int(time.time())))


def _check_price_alerts(appids):
    for appid in appids:
        wl = db.q1("SELECT * FROM wishlist WHERE appid=?", (appid,))
        if not wl:
            continue
        price = db.q1(
            "SELECT * FROM price_history WHERE appid=? ORDER BY ts DESC LIMIT 1",
            (appid,),
        )
        if not price or not price["price_final"]:
            continue
        target = wl["target_price"]
        if target and price["price_final"] <= target:
            recent = db.q1(
                "SELECT 1 FROM notifications WHERE appid=? AND kind='price_target' "
                "AND ts > ?", (appid, int(time.time()) - 6 * 3600),
            )
            if recent:
                continue
            db.execute(
                "INSERT INTO notifications(appid, kind, message, old_value, "
                "new_value, ts) VALUES(?,?,?,?,?,?)",
                (appid, "price_target",
                 "Wishlist price target reached: %s" % (wl["name"] or appid),
                 None, str(price["price_final"]), int(time.time())),
            )
        elif price["discount_pct"] and price["discount_pct"] > 0:
            recent = db.q1(
                "SELECT 1 FROM notifications WHERE appid=? AND kind='discount' "
                "AND ts > ?", (appid, int(time.time()) - 12 * 3600),
            )
            if recent:
                continue
            db.execute(
                "INSERT INTO notifications(appid, kind, message, old_value, "
                "new_value, ts) VALUES(?,?,?,?,?,?)",
                (appid, "discount",
                 "Now %d%% off: %s" % (price["discount_pct"],
                                       wl["name"] or appid),
                 None, str(price["discount_pct"]), int(time.time())),
            )


def get_status():
    s = dict(status)
    s["threads_alive"] = sum(1 for t in threads if t.is_alive())
    s["queue"] = _seed_queue.qsize()
    return s


def export_rows(table, appid=None):
    """Rows for CSV export."""
    if table == "players" and appid:
        return db.q(
            "SELECT ts, players FROM player_snapshots WHERE appid=? "
            "ORDER BY ts", (appid,))
    if table == "players":
        return db.q(
            "SELECT appid, ts, players FROM player_snapshots ORDER BY ts")
    if table == "prices" and appid:
        return db.q(
            "SELECT ts, price_final, price_initial, discount_pct, currency "
            "FROM price_history WHERE appid=? ORDER BY ts", (appid,))
    if table == "prices":
        return db.q(
            "SELECT appid, ts, price_final, price_initial, discount_pct, currency "
            "FROM price_history ORDER BY ts")
    if table == "wishlist":
        return db.q(
            "SELECT w.appid, COALESCE(d.name, w.name, a.name) AS name, "
            "w.added_at, w.target_price, d.price_final, d.discount_pct, "
            "d.currency FROM wishlist w LEFT JOIN details d ON d.appid=w.appid "
            "LEFT JOIN apps a ON a.appid=w.appid")
    if table == "daily_players" and appid:
        return db.q(
            "SELECT day, peak, last FROM daily_players WHERE appid=? ORDER BY day",
            (appid,))
    return []
