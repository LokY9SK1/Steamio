# SteamIO

An open-source, self-hosted alternative to SteamDB: game details, price
tracking, player statistics, discount monitoring and a personal wishlist —
all in a clean modern interface.

**Zero dependencies.** The entire app (backend, database, charts, launcher)
runs on the Python 3 standard library. Nothing to install besides Python
itself.

---

## 🚀 Quick start (Windows)

1. Install Python 3 if you don't have it: [python.org/downloads](https://www.python.org/downloads/)
   — during setup, tick **"Add python.exe to PATH"**.
2. Double-click **`Start SteamIO.bat`**.
3. Your browser opens at **http://127.0.0.1:8737** — that's the whole app.

A first-run setup wizard in the browser asks for your country (default:
Slovakia → EUR) and theme. That's it.

## 🖱️ Even easier: the graphical launcher

Double-click **`launcher.pyw`** (Windows) for a small control window with:

- ▶ **Start / Stop** server
- 🌐 **Open app** in your browser
- 📁 Open the data folder
- **Start with Windows** toggle (adds itself to the Startup folder)

There is also `Install autostart (Windows).bat` if you prefer one-click
auto-start setup.

On macOS / Linux run `./start.sh`.

## 📖 What it does

| Area | Features |
| --- | --- |
| Game pages | Full details: developer, publisher, release date, genres, categories, platforms, languages, Steam rating, Metacritic, screenshots, Steam Deck status, store link, AppID |
| Prices | Current price in your currency, discount, **lowest recorded price**, regional comparison across ~24 countries, recorded price history chart, CSV export |
| Players | Live concurrent players, 24h/7d/30d/all-time ranges, all-time peak, monthly history tables, comparison overlay of up to 4 games |
| Discovery | Most played (live Steam charts), trending (2-week players), biggest discounts, "approaching historical low" deals, new releases, free games, Early Access, advanced filters |
| Personal | Wishlist with hourly price checks, **target price notifications**, tracked games, recently viewed, light/dark theme |
| Settings | Country & currency (60+ countries), snapshot interval, optional Steam Web API key (configured in the UI — never in code), cache controls, server status, CSV exports |

### Where the data comes from (all public, no scraping of SteamDB)

- `store.steampowered.com/api/storesearch` — live key-free game search
- `IStoreService/GetAppList` — full app index (needs the optional API key;
  Valve retired the key-free `ISteamApps/GetAppList` endpoint)
- `store.steampowered.com/api/appdetails` — details, prices per country
- `ISteamUserStats/GetNumberOfCurrentPlayers` — live concurrent players
- `ISteamChartsService/GetMostPlayedGames` — most played + daily peak
- `store.steampowered.com/appreviews` — Steam review scores
- `ISteamNews/GetNewsForApp` — game update/news history
- SteamSpy public API — trending / top played lists
- steamcharts.com public pages — historical daily & monthly player counts,
  all-time peak (best effort, merged with local data)

### Honest note about history

Steam does not publish historical price/player data. SteamIO therefore
**records its own history**: every hour it samples prices and player counts
for your wishlist, tracked games, and the current top charts — and every
game you open is sampled immediately. Public monthly history from
steamcharts.com is merged in when available, so charts can go back years
for popular games. Nothing in the app is simulated or faked: if data isn't
there yet, the UI says so.

## ⚙️ How it works

```
launcher.pyw          graphical control panel (Start/Stop/browser/autostart)
Start SteamIO.bat     one-click Windows start
server/
  app.py              HTTP server + JSON API (stdlib http.server)
  db.py               SQLite layer + migrations (data/steamio.db)
  steam_api.py        public Steam endpoints, rate limiting, caching
  scheduler.py        background refresh: seeding, snapshots, alerts
web/
  index.html + js/    single-page app, custom dependency-free charts
data/                 created at first run — the SQLite database
```

- **Port:** 8737 (local only, bound to `127.0.0.1`). Change with
  `STEAMIO_PORT` or `--port`.
- **Caching:** API responses are cached in memory + SQLite (details 6h,
  prices 45min, charts 5–30min) so Steam is never hammered.
- **Backups:** copy the `data/` folder. That's your whole database.

## ❓ Troubleshooting

- **"Python was not found"** — install Python and tick *Add to PATH*, or
  restart the terminal after installing.
- **Port already in use** — another SteamIO is already running; just open
  http://127.0.0.1:8737, or set `STEAMIO_PORT`.
- **A game shows no details** — the app fetches details on first open; if
  Steam was unreachable, click *Refresh data* on the game page.
- **Charts look empty** — that's normal on day one; see the note above.
  Wishlist a few games to build rich history fast.

## 📄 License

MIT — use it, modify it, share it.
