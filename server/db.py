"""SQLite database layer: schema, migrations, and helpers.

Zero external dependencies - uses only the Python standard library.
Thread-local connections, WAL mode for concurrent reads.
"""

import os
import sqlite3
import threading
import time

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "steamio.db")

_local = threading.local()

SCHEMA_VERSION = 1

MIGRATIONS = {
    1: """
    CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT
    );

    CREATE TABLE IF NOT EXISTS apps (
        appid INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT,
        fetched_details INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_apps_name ON apps(name);

    CREATE TABLE IF NOT EXISTS details (
        appid INTEGER PRIMARY KEY,
        name TEXT,
        type TEXT,
        header_image TEXT,
        short_description TEXT,
        developers TEXT,
        publishers TEXT,
        release_date TEXT,
        release_ts INTEGER,
        coming_soon INTEGER DEFAULT 0,
        genres TEXT,
        categories TEXT,
        platforms TEXT,
        languages TEXT,
        language_count INTEGER,
        metacritic INTEGER,
        rating_pct INTEGER,
        rating_label TEXT,
        review_count INTEGER,
        is_free INTEGER DEFAULT 0,
        price_final INTEGER,
        price_initial INTEGER,
        discount_pct INTEGER DEFAULT 0,
        currency TEXT,
        cc TEXT,
        screenshots TEXT,
        updated_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_details_discount ON details(discount_pct DESC);
    CREATE INDEX IF NOT EXISTS idx_details_type ON details(type);
    CREATE INDEX IF NOT EXISTS idx_details_release ON details(release_ts DESC);

    CREATE TABLE IF NOT EXISTS price_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        appid INTEGER NOT NULL,
        cc TEXT NOT NULL,
        price_final INTEGER,
        price_initial INTEGER,
        discount_pct INTEGER DEFAULT 0,
        currency TEXT,
        ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ph_app ON price_history(appid, cc, ts);
    CREATE INDEX IF NOT EXISTS idx_ph_ts ON price_history(ts DESC);

    CREATE TABLE IF NOT EXISTS player_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        appid INTEGER NOT NULL,
        players INTEGER,
        ts INTEGER NOT NULL,
        source TEXT DEFAULT 'api'
    );
    CREATE INDEX IF NOT EXISTS idx_ps_app ON player_snapshots(appid, ts);

    CREATE TABLE IF NOT EXISTS daily_players (
        appid INTEGER NOT NULL,
        day TEXT NOT NULL,
        peak INTEGER NOT NULL,
        last INTEGER,
        source TEXT,
        PRIMARY KEY (appid, day)
    );

    CREATE TABLE IF NOT EXISTS monthly_players (
        appid INTEGER NOT NULL,
        month TEXT NOT NULL,
        avg_players INTEGER,
        peak INTEGER,
        gain_pct REAL,
        source TEXT DEFAULT 'steamcharts',
        PRIMARY KEY (appid, month)
    );

    CREATE TABLE IF NOT EXISTS wishlist (
        appid INTEGER PRIMARY KEY,
        added_at INTEGER NOT NULL,
        target_price INTEGER,
        name TEXT
    );

    CREATE TABLE IF NOT EXISTS tracked (
        appid INTEGER PRIMARY KEY,
        added_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        appid INTEGER,
        kind TEXT,
        message TEXT,
        old_value TEXT,
        new_value TEXT,
        ts INTEGER NOT NULL,
        read INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
    );

    CREATE TABLE IF NOT EXISTS regional_prices (
        appid INTEGER NOT NULL,
        cc TEXT NOT NULL,
        price_final INTEGER,
        price_initial INTEGER,
        discount_pct INTEGER,
        currency TEXT,
        ts INTEGER NOT NULL,
        PRIMARY KEY (appid, cc)
    );

    CREATE TABLE IF NOT EXISTS recently_viewed (
        appid INTEGER PRIMARY KEY,
        name TEXT,
        ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_cache (
        key TEXT PRIMARY KEY,
        value TEXT,
        ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS history_meta (
        appid INTEGER PRIMARY KEY,
        all_time_peak INTEGER,
        all_time_peak_ts INTEGER,
        source TEXT,
        updated_at INTEGER
    );
    """,
}


def get_db():
    conn = getattr(_local, "conn", None)
    if conn is None:
        os.makedirs(DATA_DIR, exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def init_db():
    conn = get_db()
    conn.execute(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)"
    )
    current = conn.execute(
        "SELECT value FROM meta WHERE key='schema_version'"
    ).fetchone()
    current_v = int(current["value"]) if current else 0
    for v in sorted(MIGRATIONS):
        if v > current_v:
            conn.executescript(MIGRATIONS[v])
            conn.execute(
                "INSERT INTO meta(key, value) VALUES('schema_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (str(v),),
            )
            conn.commit()


def migrate():
    """Run pending migrations (called on startup; safe to re-run)."""
    init_db()
    return SCHEMA_VERSION


def q(sql, params=()):
    return get_db().execute(sql, params).fetchall()


def q1(sql, params=()):
    return get_db().execute(sql, params).fetchone()


def execute(sql, params=()):
    conn = get_db()
    cur = conn.execute(sql, params)
    conn.commit()
    return cur


def executemany(sql, rows):
    conn = get_db()
    conn.executemany(sql, rows)
    conn.commit()


def setting(key, default=None):
    row = q1("SELECT value FROM settings WHERE key=?", (key,))
    return row["value"] if row else default


def set_setting(key, value):
    execute(
        "INSERT INTO settings(key, value) VALUES(?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)),
    )


def cache_get(key, ttl):
    row = q1("SELECT value, ts FROM api_cache WHERE key=?", (key,))
    if row and (time.time() - row["ts"]) < ttl:
        return row["value"]
    return None


def cache_set(key, value):
    execute(
        "INSERT INTO api_cache(key, value, ts) VALUES(?, ?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value, ts=excluded.ts",
        (key, value, int(time.time())),
    )


def meta_get(key, default=None):
    row = q1("SELECT value FROM meta WHERE key=?", (key,))
    return row["value"] if row else default


def meta_set(key, value):
    execute(
        "INSERT INTO meta(key, value) VALUES(?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)),
    )


def db_size_bytes():
    try:
        return os.path.getsize(DB_PATH) + os.path.getsize(DB_PATH + "-wal")
    except OSError:
        return 0
