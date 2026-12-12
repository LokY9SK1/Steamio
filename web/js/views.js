/* ==========================================================================
   SteamIO — views. Each view is an async function (container, params).
   ========================================================================== */

var Views = {};
var $ = function (sel, el) { return (el || document).querySelector(sel); };
var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };

function chartsReg() {
  return window.__charts || (window.__charts = []);
}
function destroyCharts() {
  chartsReg().forEach(function (c) { try { c.destroy(); } catch (e) {} });
  window.__charts = [];
}

function chartBox(title, height, id) {
  return '<div class="chart-box">' +
    '<div class="chart-head"><h3>' + esc(title) + "</h3>" +
    '<div class="chart-legend" id="' + (id || "") + '-legend"></div></div>' +
    '<div class="chart-canvas-wrap"><canvas id="' + (id || "") +
    '" data-h="' + height + '"></canvas></div></div>';
}

function gameCard(c, extraMeta) {
  var price;
  if (c.is_free) price = '<span class="price-free">Free to Play</span>';
  else if (c.price_final !== null && c.price_final !== undefined) {
    price = '<span class="price-badge">' +
      (c.discount_pct > 0 ? '<span class="disc-tag">-' + c.discount_pct + "%</span>" +
        '<span class="price-old">' + fmtPrice(c.price_initial, c.currency) + "</span>" : "") +
      '<span class="price-now">' + fmtPrice(c.price_final, c.currency) + "</span></span>";
  } else price = '<span class="faint small">price unknown</span>';

  var rating = c.rating_pct
    ? '<span class="rating-chip">👍 <b>' + c.rating_pct + "%</b></span>" : "";
  var img = c.header_image
    ? '<img class="cap" loading="lazy" src="' + esc(c.header_image) + '" alt="">'
    : '<div class="cap skel" style="aspect-ratio:460/215"></div>';

  return '<div class="game-card" data-appid="' + c.appid + '">' + img +
    '<button class="wl-btn" data-wl="' + c.appid + '" title="Add to wishlist">' +
    '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.7-10-9.3C.4 8.4 2.4 4.5 6 4.5c2.2 0 3.7 1.2 6 3.6 2.3-2.4 3.8-3.6 6-3.6 3.6 0 5.6 3.9 4 7.2C19.5 16.3 12 21 12 21z"/></svg></button>' +
    '<div class="gc-body"><div class="gc-name">' + esc(c.name) + "</div>" +
    '<div class="gc-meta"><span>' + price + "</span>" + rating + "</div>" +
    (extraMeta ? '<div class="small muted" style="margin-top:4px">' + extraMeta + "</div>" : "") +
    "</div></div>";
}

function emptyState(icon, title, sub, action) {
  return '<div class="empty-state"><div class="big">' + icon + "</div><h3>" + esc(title) +
    "</h3><p>" + esc(sub || "") + "</p>" + (action || "") + "</div>";
}

function errorState(msg) {
  return emptyState("⚠️", "Something went wrong", msg,
    '<button class="btn" onclick="App.route()">Retry</button>');
}

function skeletons(n, cls) {
  var out = "";
  for (var i = 0; i < n; i++) out += '<div class="skel ' + (cls || "card-skel") + '"></div>';
  return out;
}

function bindCards(el) {
  $$(".game-card", el).forEach(function (card) {
    card.addEventListener("click", function (ev) {
      if (ev.target.closest(".wl-btn")) return;
      location.hash = "#/game/" + card.dataset.appid;
    });
  });
  $$("[data-wl]", el).forEach(function (btn) {
    btn.addEventListener("click", async function (ev) {
      ev.stopPropagation();
      var appid = btn.dataset.wl;
      try {
        if (btn.classList.contains("on")) {
          await API.del("/api/wishlist/" + appid);
          btn.classList.remove("on");
          App.toast("Removed from wishlist");
        } else {
          await API.post("/api/wishlist", { appid: parseInt(appid, 10) });
          btn.classList.add("on");
          App.toast("Added to wishlist", "success");
          App.refreshWlSet();
        }
        if (App.state.view === "wishlist") App.route();
      } catch (e) { App.toast(e.message, "error"); }
    });
  });
}

function markWishlist(el) {
  $$(".game-card", el).forEach(function (card) {
    if (App.wlSet.has(parseInt(card.dataset.appid, 10))) {
      var b = card.querySelector(".wl-btn");
      if (b) b.classList.add("on");
    }
  });
}

function rangeTabsHtml(id, ranges, active) {
  return '<div class="rangetabs" id="' + id + '">' + ranges.map(function (r) {
    return '<button data-r="' + r + '"' + (r === active ? ' class="active"' : "") + ">" +
      { "24h": "24h", "7d": "7 days", "30d": "30 days", "all": "All time" }[r] + "</button>";
  }).join("") + "</div>";
}

/* =========================================================================
   HOME
   ========================================================================= */

Views.home = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Dashboard</h1>' +
    '<div class="sub">Live overview of the games you follow and the data SteamIO has collected.</div></div>' +
    '<div class="grid cols-4" id="statCards">' + skeletons(4) + "</div>" +
    '<div class="note" style="margin:16px 0" id="homeNote"></div>' +
    '<div class="grid cols-2" style="margin-top:16px">' +
    '<div><h3 style="margin:0 0 10px">🔥 Most played right now</h3>' +
    '<div class="table-wrap" id="homeMost">' + skeletons(4, "row-skel") + "</div></div>" +
    '<div><h3 style="margin:0 0 10px">🏷️ Biggest discounts</h3><div id="homeDisc" class="game-grid">' +
    skeletons(4) + "</div></div></div>" +
    '<h3 style="margin:20px 0 10px">🕓 Recently viewed</h3><div id="homeRecent" class="game-grid"></div>' +
    '<h3 style="margin:20px 0 10px">💚 Wishlist activity</h3><div class="table-wrap" id="homeWl"></div>';

  var d, st;
  try {
    [d, st] = await Promise.all([API.get("/api/dashboard"), API.get("/api/status")]);
  } catch (e) { el.innerHTML = errorState(e.message); return; }

  var c = d.counts;
  $("#statCards", el).innerHTML = [
    ["Games in catalog", fmtNum(c.catalog), "detailed records cached"],
    ["Apps indexed", fmtNum(c.apps), "searchable by name"],
    ["Price points", fmtNum(c.price_points), "history recorded by SteamIO"],
    ["Player snapshots", fmtNum(c.player_points), "concurrent player samples"],
  ].map(function (s) {
    return '<div class="card stat-card"><span class="stat-label">' + s[0] +
      '</span><span class="stat-value">' + s[1] + '</span><span class="stat-sub">' + s[2] + "</span></div>";
  }).join("");

  var total = c.price_points + c.player_points;
  $("#homeNote", el).innerHTML = total < 100
    ? "<b>Collecting data…</b> SteamIO records price and player history itself, starting from installation. " +
      "History charts fill in as the hourly refresh runs — wishlist and tracked games are sampled every hour, " +
      "and any game you open is sampled immediately."
    : "<b>Data collection active.</b> Next automatic refresh: hourly. Track games from their pages to sample them more precisely.";

  var most = $("#homeMost", el);
  if (d.most_played.length) {
    most.innerHTML = '<table class="tbl"><thead><tr><th>#</th><th>Game</th><th class="num">Playing now</th><th class="num">Rank last week</th></tr></thead><tbody>' +
      d.most_played.slice(0, 10).map(function (g) {
        return '<tr class="rowlink" data-appid="' + g.appid + '"><td class="faint">' + g.rank +
          '</td><td><div class="gcell">' + (g.header_image ? '<img src="' + esc(g.header_image) + '" loading="lazy">' : "") +
          '<span class="g-name">' + esc(g.name || "App " + g.appid) + "</span></div></td>" +
          '<td class="num"><b>' + fmtNum(g.concurrent) + "</b></td>" +
          '<td class="num">' + (g.last_week_rank || "–") + "</td></tr>";
      }).join("") + "</tbody></table>";
    $$(".rowlink", most).forEach(function (r) {
      r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
    });
  } else {
    most.innerHTML = emptyState("📡", "Waiting for Steam charts", "The most-played list appears after the first successful fetch.", "");
  }

  var disc = $("#homeDisc", el);
  disc.innerHTML = d.discounts.length
    ? d.discounts.map(function (g) { return gameCard(g); }).join("")
    : emptyState("🏷️", "No discounts recorded yet", "Discounted games show up here once catalog data is fetched.", "");
  bindCards(disc); markWishlist(disc);

  var rec = $("#homeRecent", el);
  rec.innerHTML = d.recently_viewed.length
    ? d.recently_viewed.map(function (g) {
      return gameCard({ appid: g.appid, name: g.name || "App " + g.appid, header_image: g.header_image },
        "viewed " + timeAgo(g.ts));
    }).join("")
    : emptyState("🎮", "Nothing here yet", "Games you open will appear here for quick access.", "");
  bindCards(rec); markWishlist(rec);

  var wl = $("#homeWl", el);
  wl.innerHTML = d.wishlist_changes.length
    ? '<table class="tbl"><thead><tr><th>Wishlisted game</th><th class="num">Current price</th><th class="num">Discount</th><th class="num">Checked</th></tr></thead><tbody>' +
      d.wishlist_changes.map(function (r) {
        return '<tr class="rowlink" data-appid="' + r.appid + '"><td><div class="gcell">' +
          (r.header_image ? '<img src="' + esc(r.header_image) + '" loading="lazy">' : "") +
          '<span class="g-name">' + esc(r.name || "App " + r.appid) + "</span></div></td>" +
          '<td class="num"><b>' + fmtPrice(r.price_final, r.currency) + "</b></td>" +
          '<td class="num">' + (r.discount_pct ? '<span class="disc-tag">-' + r.discount_pct + "%</span>" : "–") + "</td>" +
          '<td class="num faint">' + timeAgo(r.ts) + "</td></tr>";
      }).join("") + "</tbody></table>"
    : emptyState("💚", "Your wishlist is quiet", "Add games to your wishlist and SteamIO will watch their prices for you.", "");
  $$(".rowlink", wl).forEach(function (r) {
    r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
  });
};

/* =========================================================================
   GAMES (browse)
   ========================================================================= */

Views.games = async function (el, params) {
  params = params || {};
  var p = {
    q: params.q || "", filter: params.filter || "all",
    platform: params.platform || "", sort: params.sort || "discount",
    genre: params.genre || "", offset: parseInt(params.offset || 0, 10),
  };
  el.innerHTML = '<div class="page-head"><h1>Games</h1>' +
    '<div class="sub">Browse the local catalog with details, prices and ratings.</div></div>' +
    '<div class="filter-bar">' +
    '<div class="f-group"><label class="f-label">Search</label><input type="text" id="gQ" value="' + esc(p.q) + '" placeholder="Name contains…"></div>' +
    '<div class="f-group"><label class="f-label">Category</label><select id="gFilter">' +
    [["all", "All"], ["released", "Released"], ["discount", "On discount"], ["free", "Free to play"],
     ["paid", "Paid"], ["early_access", "Early Access"]].map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === p.filter ? " selected" : "") + ">" + o[1] + "</option>";
    }).join("") + "</select></div>" +
    '<div class="f-group"><label class="f-label">Platform</label><select id="gPlatform">' +
    [["", "Any"], ["windows", "Windows"], ["mac", "macOS"], ["linux", "Linux"]].map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === p.platform ? " selected" : "") + ">" + o[1] + "</option>";
    }).join("") + "</select></div>" +
    '<div class="f-group"><label class="f-label">Genre contains</label><input type="text" id="gGenre" value="' + esc(p.genre) + '" placeholder="e.g. RPG"></div>' +
    '<div class="f-group"><label class="f-label">Sort by</label><select id="gSort">' +
    [["discount", "Biggest discount"], ["rating", "Best rated"], ["release", "Newest"],
     ["price_asc", "Price ↑"], ["price_desc", "Price ↓"], ["name", "Name A→Z"]].map(function (o) {
      return '<option value="' + o[0] + '"' + (o[0] === p.sort ? " selected" : "") + ">" + o[1] + "</option>";
    }).join("") + "</select></div>" +
    '<button class="btn primary" id="gApply">Apply</button></div>' +
    '<div id="gResults">' + skeletons(8) + "</div>";

  function apply(offset) {
    var q = {
      q: $("#gQ", el).value, filter: $("#gFilter", el).value,
      platform: $("#gPlatform", el).value, genre: $("#gGenre", el).value,
      sort: $("#gSort", el).value, offset: offset || 0,
    };
    location.hash = "#/games?" + new URLSearchParams(q).toString();
  }
  $("#gApply", el).addEventListener("click", function () { apply(0); });
  $("#gQ", el).addEventListener("keydown", function (ev) { if (ev.key === "Enter") apply(0); });

  var qs = Object.assign({}, p);
  var res;
  try {
    res = await API.get("/api/games?" + new URLSearchParams(qs).toString());
  } catch (e) { $("#gResults", el).innerHTML = errorState(e.message); return; }

  var out = res.games.length
    ? '<div class="game-grid">' + res.games.map(function (g) { return gameCard(g); }).join("") + "</div>"
    : emptyState("🔍", "No games match", "The catalog grows automatically from the most played games, trending lists, and every game you open or search.", "");
  var pages = Math.ceil(res.total / res.limit);
  var page = Math.floor(res.offset / res.limit) + 1;
  if (pages > 1) {
    out += '<div class="pager">' +
      '<button class="btn" id="pgPrev"' + (page <= 1 ? " disabled" : "") + ">← Prev</button>" +
      "<span>Page " + page + " of " + pages + " · " + fmtNum(res.total) + " games</span>" +
      '<button class="btn" id="pgNext"' + (page >= pages ? " disabled" : "") + ">Next →</button></div>";
  }
  $("#gResults", el).innerHTML = out;
  bindCards(el); markWishlist(el);
  if ($("#pgPrev", el)) $("#pgPrev", el).addEventListener("click", function () { apply(res.offset - res.limit); });
  if ($("#pgNext", el)) $("#pgNext", el).addEventListener("click", function () { apply(res.offset + res.limit); });
};

/* =========================================================================
   TRENDING
   ========================================================================= */

Views.trending = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Trending</h1>' +
    '<div class="sub">Top 100 games by players over the last two weeks (SteamSpy public data).</div></div>' +
    '<div id="trList">' + skeletons(6, "row-skel") + "</div>";
  var d;
  try { d = await API.get("/api/trending"); }
  catch (e) { $("#trList", el).innerHTML = errorState(e.message); return; }
  if (!d.games.length) {
    $("#trList", el).innerHTML = emptyState("📈", "Trending data unavailable", "SteamSpy could not be reached. It will retry automatically.", "");
    return;
  }
  $("#trList", el).innerHTML = '<div class="table-wrap"><table class="tbl"><thead><tr>' +
    "<th>#</th><th>Game</th><th class='num'>Avg concurrent (2 weeks)</th><th class='num'>Median (2 weeks)</th><th class='num'>In game now</th><th class='num'>Owners (est.)</th><th class='num'>Price</th></tr></thead><tbody>" +
    d.games.map(function (g, i) {
      var price = g.is_free ? '<span class="price-free">Free</span>'
        : fmtPrice(g.price_final, g.currency);
      return '<tr class="rowlink" data-appid="' + g.appid + '"><td class="faint">' + (i + 1) + "</td>" +
        '<td><div class="gcell">' + (g.header_image ? '<img src="' + esc(g.header_image) + '" loading="lazy">' : "") +
        '<span class="g-name">' + esc(g.name || "App " + g.appid) + "</span></div></td>" +
        '<td class="num"><b>' + fmtNum(g.avg_2w) + "</b></td>" +
        '<td class="num">' + fmtNum(g.median_2w) + "</td>" +
        '<td class="num">' + fmtNum(g.ccu_now) + "</td>" +
        '<td class="num faint">' + fmtNum(g.owners) + "</td>" +
        '<td class="num">' + price + "</td></tr>";
    }).join("") + "</tbody></table></div>";
  $$(".rowlink", el).forEach(function (r) {
    r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
  });
};

/* =========================================================================
   MOST PLAYED
   ========================================================================= */

Views.mostplayed = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Most Played</h1>' +
    '<div class="sub">Live concurrent players across Steam (official Steam Charts service, refreshed every 5 minutes).</div></div>' +
    '<div id="mpList">' + skeletons(6, "row-skel") + "</div>";
  var d;
  try { d = await API.get("/api/mostplayed"); }
  catch (e) { $("#mpList", el).innerHTML = errorState(e.message); return; }
  if (!d.games.length) {
    $("#mpList", el).innerHTML = emptyState("📡", "Charts unavailable", "Steam's charts service could not be reached. It will retry automatically.", "");
    return;
  }
  $("#mpList", el).innerHTML = '<div class="table-wrap"><table class="tbl"><thead><tr>' +
    "<th>#</th><th>Game</th><th class='num'>Playing now</th><th class='num'>Rank last week</th><th class='num'>Price</th><th class='num'>Rating</th></tr></thead><tbody>" +
    d.games.map(function (g) {
      var price = g.is_free ? '<span class="price-free">Free</span>'
        : (g.discount_pct > 0
          ? '<span class="disc-tag">-' + g.discount_pct + "%</span> " + fmtPrice(g.price_final, g.currency)
          : fmtPrice(g.price_final, g.currency));
      return '<tr class="rowlink" data-appid="' + g.appid + '"><td class="faint">' + g.rank + "</td>" +
        '<td><div class="gcell">' + (g.header_image ? '<img src="' + esc(g.header_image) + '" loading="lazy">' : "") +
        '<span class="g-name">' + esc(g.name || "App " + g.appid) + "</span></div></td>" +
        '<td class="num"><b>' + fmtNum(g.concurrent) + "</b></td>" +
        '<td class="num">' + (g.last_week_rank || "–") + "</td>" +
        '<td class="num">' + price + "</td>" +
        '<td class="num">' + (g.rating_pct ? g.rating_pct + "%" : "–") + "</td></tr>";
    }).join("") + "</tbody></table></div>" +
    '<p class="small faint" style="margin-top:10px">Last data refresh: ' + (d.updated ? timeAgo(parseInt(d.updated, 10)) : "just now") +
    " · SteamIO samples the top games hourly and stores the history locally.</p>";
  $$(".rowlink", el).forEach(function (r) {
    r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
  });
};

/* =========================================================================
   PRICE HISTORY
   ========================================================================= */

Views.pricehistory = async function (el, params) {
  params = params || {};
  var appid = parseInt(params.appid || 0, 10);
  el.innerHTML = '<div class="page-head"><h1>Price History</h1>' +
    '<div class="sub">Every price change SteamIO records is stored permanently. Pick a game to see its chart.</div></div>' +
    '<div class="filter-bar"><div class="f-group" style="flex:1;min-width:260px">' +
    '<label class="f-label">Game</label><input type="text" id="phPick" placeholder="Search for a game…" autocomplete="off"></div>' +
    '<div id="phInfo" class="small muted"></div></div>' +
    '<div id="phChart"></div>' +
    '<h3 style="margin:20px 0 10px">Recent price changes (all tracked games)</h3>' +
    '<div id="phChanges">' + skeletons(4, "row-skel") + "</div>";

  App.attachGamePicker($("#phPick", el), function (g) {
    location.hash = "#/pricehistory?appid=" + g.appid;
  });

  if (appid) {
    $("#phInfo", el).textContent = "App " + appid;
    var wrap = $("#phChart", el);
    wrap.innerHTML = skeletons(1);
    var d;
    try { d = await API.get("/api/game/" + appid + "/prices"); }
    catch (e) { wrap.innerHTML = errorState(e.message); return; }
    if (!d.series.length) {
      wrap.innerHTML = emptyState("📉", "No price history for this game yet",
        "Prices are sampled hourly for wishlisted and tracked games, and whenever you open the game's page. Add it to your wishlist or open it again later to start recording.",
        '<button class="btn primary" onclick="API.post(\'/api/wishlist\',{appid:' + appid + '}).then(function(){App.toast(\'Added to wishlist — price will be tracked\',\'success\')})">Track this price</button>');
    } else {
      wrap.innerHTML = chartBox("Price (" + (d.series[d.series.length - 1].currency || "") + ")", 300, "phC");
      chartsReg().push(new SteamCharts.LineChart($("#phC", el), {
        series: [{
          name: "Price", color: "#4cc2ff",
          points: d.series.map(function (p) { return { t: p.t, v: (p.final || 0) / 100 }; }),
        }],
        valueFmt: function (v) { return v.toFixed(2); },
      }));
    }
  } else {
    $("#phChart", el).innerHTML = '<div class="note">Select a game above to plot its recorded price history.</div>';
  }

  var ch;
  try { ch = await API.get("/api/price-changes"); }
  catch (e) { $("#phChanges", el).innerHTML = errorState(e.message); return; }
  $("#phChanges", el).innerHTML = ch.changes.length
    ? '<div class="table-wrap"><table class="tbl"><thead><tr><th>Game</th><th class="num">Price</th><th class="num">Discount</th><th class="num">When</th></tr></thead><tbody>' +
      ch.changes.map(function (r) {
        return '<tr class="rowlink" data-appid="' + r.appid + '"><td><div class="gcell">' +
          (r.header_image ? '<img src="' + esc(r.header_image) + '" loading="lazy">' : "") +
          '<span class="g-name">' + esc(r.name || "App " + r.appid) + "</span></div></td>" +
          '<td class="num"><b>' + fmtPrice(r.price_final, r.currency) + "</b></td>" +
          '<td class="num">' + (r.discount_pct ? '<span class="disc-tag">-' + r.discount_pct + "%</span>" : "–") + "</td>" +
          '<td class="num faint">' + timeAgo(r.ts) + "</td></tr>";
      }).join("") + "</tbody></table></div>"
    : emptyState("🕐", "No changes recorded yet", "Price changes appear here once games are being monitored for a while.", "");
  $$(".rowlink", $("#phChanges", el)).forEach(function (r) {
    r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
  });
};

/* =========================================================================
   DISCOUNTS
   ========================================================================= */

Views.discounts = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Discounts</h1>' +
    '<div class="sub">Current deals in the catalog, and games close to their lowest recorded price.</div></div>' +
    '<div id="discMain">' + skeletons(8) + "</div>";
  var d, lows;
  try {
    [d, lows] = await Promise.all([API.get("/api/discounts"), API.get("/api/approaching-lows")]);
  } catch (e) { $("#discMain", el).innerHTML = errorState(e.message); return; }

  var html = "";
  if (lows.games.length) {
    html += '<h3 style="margin:0 0 10px">🎯 Approaching their historical low</h3>' +
      '<div class="game-grid">' + lows.games.map(function (g) { return gameCard(g); }).join("") + "</div>";
  }
  html += '<h3 style="margin:22px 0 10px">🏷️ All current discounts</h3>';
  html += d.games.length
    ? '<div class="game-grid">' + d.games.map(function (g) { return gameCard(g); }).join("") + "</div>"
    : emptyState("🏷️", "No discounts in the catalog right now",
      "Discount data comes from the cached catalog. It refreshes continuously — try the Refresh catalog button in Settings.", "");
  $("#discMain", el).innerHTML = html;
  bindCards(el); markWishlist(el);
};

/* =========================================================================
   CHARTS (player analytics explorer)
   ========================================================================= */

Views.charts = async function (el, params) {
  params = params || {};
  var appid = parseInt(params.appid || 0, 10);
  var range = params.range || "all";
  var cmpIds = (params.cmp || "").split(",").filter(Boolean).map(Number).slice(0, 3);

  el.innerHTML = '<div class="page-head"><h1>Charts</h1>' +
    '<div class="sub">Interactive player statistics with multiple time ranges and game comparison.</div></div>' +
    '<div class="filter-bar">' +
    '<div class="f-group" style="flex:1;min-width:240px"><label class="f-label">Primary game</label>' +
    '<input type="text" id="chPick" placeholder="Search for a game…" autocomplete="off"></div>' +
    rangeTabsHtml("chRange", ["24h", "7d", "30d", "all"], range) +
    '<div class="f-group"><label class="f-label">Overlay up to 3 more games</label>' +
    '<input type="text" id="chCmp" placeholder="Add game to overlay…" autocomplete="off"></div>' +
    '<button class="btn" id="chClear">Clear overlay</button></div>' +
    '<div id="chMain">' + skeletons(2) + "</div>";

  App.attachGamePicker($("#chPick", el), function (g) {
    location.hash = "#/charts?appid=" + g.appid + "&range=" + range + "&cmp=" + cmpIds.join(",");
  });
  App.attachGamePicker($("#chCmp", el), function (g) {
    if (g.appid === appid || cmpIds.indexOf(g.appid) >= 0) return;
    var all = [appid].concat(cmpIds, [g.appid]).filter(Boolean).slice(0, 4);
    cmpIds = all.slice(1);
    location.hash = "#/charts?appid=" + (all[0] || "") + "&range=" + range + "&cmp=" + cmpIds.join(",");
  });
  $("#chClear", el).addEventListener("click", function () {
    location.hash = "#/charts?appid=" + (appid || "") + "&range=" + range;
  });
  $$("#chRange button", el).forEach(function (b) {
    b.addEventListener("click", function () {
      location.hash = "#/charts?appid=" + (appid || "") + "&range=" + b.dataset.r + "&cmp=" + cmpIds.join(",");
    });
  });

  var main = $("#chMain", el);
  if (!appid) {
    main.innerHTML = '<div class="note">Search for a game above — or open any game page and click “View charts”.</div>';
    return;
  }

  var series = [];
  var names = {};
  var ids = [appid].concat(cmpIds);
  var results = await Promise.all(ids.map(function (id) {
    return API.get("/api/chart-compare?appids=" + id + "&range=" + range)
      .then(function (d) { return d.ranges[String(id)]; })
      .catch(function () { return null; });
  }));

  results.forEach(function (r, i) {
    if (!r) return;
    var pts = r.series.length ? r.series
      : r.daily.map(function (d) { return { t: d.t, v: d.v }; });
    if (!pts.length && r.monthly.length) {
      pts = r.monthly.map(function (m) { return { t: m.t, v: m.peak }; });
    }
    if (pts.length) series.push({ name: "App " + ids[i], points: pts });
  });

  main.innerHTML =
    chartBox("Concurrent players — " + ({ "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days", "all": "all recorded history" }[range]), 320, "chLine") +
    '<h3 style="margin:18px 0 10px">Monthly statistics</h3><div id="chMonthly"></div>';

  if (!series.length) {
    $("#chLine", el).closest(".chart-box").insertAdjacentHTML("afterend",
      '<div class="note" style="margin-top:12px"><b>No history yet.</b> SteamIO records player history locally from the moment a game is first sampled (opening its page, wishlisting or tracking it). Public monthly history from steamcharts.com is merged in when available.</div>');
  } else {
    chartsReg().push(new SteamCharts.LineChart($("#chLine", el), {
      series: series, valueFmt: fmtNum,
    }));
  }

  var hist;
  try { hist = await API.get("/api/game/" + appid + "/history"); }
  catch (e) { hist = null; }
  var mEl = $("#chMonthly", el);
  if (hist && hist.monthly.length) {
    mEl.innerHTML = chartBox("Monthly peak & average players", 300, "chBar") +
      '<div class="table-wrap" style="margin-top:12px"><table class="tbl"><thead><tr><th>Month</th><th class="num">Avg. players</th><th class="num">Peak</th><th class="num">Gain</th></tr></thead><tbody>' +
      hist.monthly.slice().reverse().map(function (m) {
        return "<tr><td>" + esc(m.t) + "</td><td class='num'>" + fmtNum(m.avg) + "</td>" +
          "<td class='num'><b>" + fmtNum(m.peak) + "</b></td>" +
          "<td class='num'>" + (m.gain_pct === null || m.gain_pct === undefined ? "–" : m.gain_pct + "%") + "</td></tr>";
      }).join("") + "</tbody></table></div>";
    chartsReg().push(new SteamCharts.BarChart($("#chBar", el), {
      groups: hist.monthly.slice(-24).map(function (m) {
        return { label: m.t, values: [
          { name: "Avg", v: m.avg || 0, color: "#4cc2ff" },
          { name: "Peak", v: m.peak || 0, color: "#34d399" },
        ] };
      }),
      legend: ["Average", "Peak"],
    }));
  } else {
    mEl.innerHTML = emptyState("🗓️", "No monthly history yet",
      "Monthly breakdown appears when public historical data (steamcharts.com) is available for this game, or once SteamIO has recorded at least a month of its own snapshots.", "");
  }
};

/* =========================================================================
   COMPARE
   ========================================================================= */

Views.compare = async function (el, params) {
  params = params || {};
  var a = parseInt(params.a || 0, 10);
  var b = parseInt(params.b || 0, 10);
  el.innerHTML = '<div class="page-head"><h1>Compare</h1>' +
    '<div class="sub">Put two games side by side: price, ratings and player statistics.</div></div>' +
    '<div class="filter-bar">' +
    '<div class="f-group" style="flex:1"><label class="f-label">Game A</label><input type="text" id="cmpA" placeholder="Search…" autocomplete="off"></div>' +
    '<div class="f-group" style="flex:1"><label class="f-label">Game B</label><input type="text" id="cmpB" placeholder="Search…" autocomplete="off"></div></div>' +
    '<div id="cmpMain"></div>';

  App.attachGamePicker($("#cmpA", el), function (g) {
    location.hash = "#/compare?a=" + g.appid + "&b=" + b;
  });
  App.attachGamePicker($("#cmpB", el), function (g) {
    location.hash = "#/compare?a=" + a + "&b=" + g.appid;
  });

  var main = $("#cmpMain", el);
  if (!a || !b) {
    main.innerHTML = '<div class="note">Pick two games to compare.</div>';
    return;
  }

  main.innerHTML = skeletons(2);
  var ga, gb;
  try {
    [ga, gb] = await Promise.all([API.get("/api/game/" + a), API.get("/api/game/" + b)]);
  } catch (e) { main.innerHTML = errorState(e.message); return; }

  function row(label, va, vb) {
    return '<div class="cmp-label">' + label + "</div><div>" + va + "</div><div>" + vb + "</div>";
  }
  function priceCell(d) {
    if (d.details.is_free) return '<span class="price-free">Free to Play</span>';
    if (d.details.price_final === null || d.details.price_final === undefined) return "–";
    var s = fmtPrice(d.details.price_final, d.details.currency);
    if (d.details.discount_pct > 0) {
      s = '<span class="disc-tag">-' + d.details.discount_pct + '%</span> <s class="faint">' +
        fmtPrice(d.details.price_initial, d.details.currency) + "</s> " + s;
    }
    return s;
  }

  main.innerHTML = '<div class="card" style="padding:0;overflow:hidden">' +
    '<div class="cmp-grid" style="border-bottom:0">' +
    '<div class="cmp-label"></div>' +
    '<div class="cmp-head">' + esc(ga.details.name || "App " + a) + "</div>" +
    '<div class="cmp-head">' + esc(gb.details.name || "App " + b) + "</div>" +
    row("Current price", priceCell(ga), priceCell(gb)) +
    row("Lowest recorded price",
      ga.recorded_low !== null ? fmtPrice(ga.recorded_low, ga.details.currency) + '<div class="small faint">since ' + timeAgo(ga.recorded_since) + "</div>" : "no data yet",
      gb.recorded_low !== null ? fmtPrice(gb.recorded_low, gb.details.currency) + '<div class="small faint">since ' + timeAgo(gb.recorded_since) + "</div>" : "no data yet") +
    row("Steam rating",
      (ga.details.rating_pct ? "👍 " + ga.details.rating_pct + "% · " + esc(ga.details.rating_label || "") + " (" + fmtNum(ga.details.review_count) + " reviews)" : "–"),
      (gb.details.rating_pct ? "👍 " + gb.details.rating_pct + "% · " + esc(gb.details.rating_label || "") + " (" + fmtNum(gb.details.review_count) + " reviews)" : "–")) +
    row("Players right now", "<b>" + fmtNum(ga.current_players) + "</b>", "<b>" + fmtNum(gb.current_players) + "</b>") +
    row("Rank last week (charts)", ga.last_week_rank || "–", gb.last_week_rank || "–") +
    row("All-time peak", fmtNum(ga.all_time_peak), fmtNum(gb.all_time_peak)) +
    row("Release date", esc(ga.details.release_date || "–"), esc(gb.details.release_date || "–")) +
    row("Developer", esc((ga.details.developers || []).join(", ") || "–"), esc((gb.details.developers || []).join(", ") || "–")) +
    row("Publisher", esc((ga.details.publishers || []).join(", ") || "–"), esc((gb.details.publishers || []).join(", ") || "–")) +
    row("Languages", (ga.details.language_count || "–") + " supported", (gb.details.language_count || "–") + " supported") +
    row("Platforms", platformsHtml(ga.details.platforms), platformsHtml(gb.details.platforms)) +
    row("Steam Deck", deckHtml(ga.deck), deckHtml(gb.deck)) +
    row("Genres", (ga.details.genres || []).slice(0, 5).map(function (g) { return '<span class="chip">' + esc(g) + "</span>"; }).join("") || "–",
      (gb.details.genres || []).slice(0, 5).map(function (g) { return '<span class="chip">' + esc(g) + "</span>"; }).join("") || "–") +
    "</div></div>" +
    '<div style="margin-top:16px">' + chartBox("Players right now vs peak today", 240, "cmpBar") + "</div>";

  chartsReg().push(new SteamCharts.BarChart($("#cmpBar", el), {
    groups: [
      { label: (ga.details.name || "A").slice(0, 14), values: [
        { v: ga.current_players || 0, color: "#4cc2ff" },
        { v: ga.peak_today || 0, color: "#34d399" },
      ] },
      { label: (gb.details.name || "B").slice(0, 14), values: [
        { v: gb.current_players || 0, color: "#4cc2ff" },
        { v: gb.peak_today || 0, color: "#34d399" },
      ] },
    ],
    legend: ["Playing now", "Peak today"],
  }));
};

function platformsHtml(p) {
  p = p || {};
  var out = [];
  if (p.windows) out.push("🪟 Windows");
  if (p.mac) out.push("🍎 macOS");
  if (p.linux) out.push("🐧 Linux");
  return out.join(" · ") || "–";
}
function deckHtml(deck) {
  if (deck === "verified") return '<span class="deck-badge verified" title="Steam Deck Verified">✓ Verified</span>';
  if (deck === "playable") return '<span class="deck-badge playable" title="Steam Deck Playable">▶ Playable</span>';
  return '<span class="deck-badge unknown" title="Steam does not expose Deck compatibility through its public API — shown only when Steam lists it in the game\'s categories.">Unknown</span>';
}

/* =========================================================================
   WISHLIST
   ========================================================================= */

Views.wishlist = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Wishlist</h1>' +
    '<div class="sub">SteamIO checks wishlisted games hourly and notifies you about price drops and target prices.</div></div>' +
    '<div id="wlMain">' + skeletons(3, "row-skel") + "</div>";
  var d;
  try { d = await API.get("/api/wishlist"); }
  catch (e) { $("#wlMain", el).innerHTML = errorState(e.message); return; }
  App.refreshWlSet();

  var main = $("#wlMain", el);
  if (!d.wishlist.length) {
    main.innerHTML = emptyState("💚", "Your wishlist is empty",
      "Use the ♥ button on any game card or game page. SteamIO will watch prices in your selected currency.",
      '<button class="btn primary" onclick="location.hash=\'#/discounts\'">Browse current discounts</button>');
    return;
  }

  main.innerHTML = '<div class="table-wrap"><table class="tbl"><thead><tr>' +
    "<th>Game</th><th class='num'>Current price</th><th class='num'>Discount</th><th class='num'>Target price</th><th class='num'>Added</th><th></th></tr></thead><tbody>" +
    d.wishlist.map(function (g) {
      return '<tr><td class="rowlink" data-appid="' + g.appid + '"><div class="gcell">' +
        (g.header_image ? '<img src="' + esc(g.header_image) + '" loading="lazy">' : "") +
        '<span class="g-name">' + esc(g.name || "App " + g.appid) + "</span></div></td>" +
        '<td class="num"><b>' + (g.is_free ? "Free" : fmtPrice(g.price_final, g.currency)) + "</b></td>" +
        '<td class="num">' + (g.discount_pct ? '<span class="disc-tag">-' + g.discount_pct + "%</span>" : "–") + "</td>" +
        '<td class="num"><input type="number" style="width:90px" min="0" step="0.01" data-target="' + g.appid +
        '" value="' + (g.target_price !== null && g.target_price !== undefined ? g.target_price / 100 : "") + '" placeholder="—"></td>' +
        '<td class="num faint">' + timeAgo(g.added_at) + "</td>" +
        '<td class="num"><button class="btn danger" data-remove="' + g.appid + '">Remove</button></td></tr>';
    }).join("") + "</tbody></table></div>" +
    '<p class="small faint" style="margin-top:10px">Tip: set a <b>target price</b> (in your currency) and SteamIO raises a notification the moment the price drops to it.</p>';

  $$(".rowlink", main).forEach(function (r) {
    r.addEventListener("click", function () { location.hash = "#/game/" + r.dataset.appid; });
  });
  $$("[data-target]", main).forEach(function (inp) {
    inp.addEventListener("change", async function () {
      var v = inp.value === "" ? null : Math.round(parseFloat(inp.value) * 100);
      try {
        await API.post("/api/wishlist", { appid: parseInt(inp.dataset.target, 10), target_price: v });
        App.toast(v === null ? "Target removed" : "Target set to " + fmtPrice(v, currentCurrency()), "success");
      } catch (e) { App.toast(e.message, "error"); }
    });
  });
  $$("[data-remove]", main).forEach(function (btn) {
    btn.addEventListener("click", async function () {
      try {
        await API.del("/api/wishlist/" + btn.dataset.remove);
        App.toast("Removed from wishlist");
        App.refreshWlSet();
        App.route();
      } catch (e) { App.toast(e.message, "error"); }
    });
  });
};

/* =========================================================================
   SETTINGS
   ========================================================================= */

Views.settings = async function (el) {
  el.innerHTML = '<div class="page-head"><h1>Settings</h1>' +
    '<div class="sub">Everything is configured here — no files to edit, no terminal needed.</div></div>' +
    '<div class="grid cols-2">' +

    '<div class="card"><h3>🌍 Region &amp; currency</h3>' +
    '<div class="f-group"><label class="f-label">Country (for Steam pricing)</label><select id="setCountry"></select></div>' +
    '<div class="f-group" style="margin-top:10px"><label class="f-label">Theme</label><select id="setTheme">' +
    '<option value="dark">Dark (default)</option><option value="light">Light</option></select></div>' +
    '<div class="f-group" style="margin-top:10px"><label class="f-label">Snapshot interval (seconds)</label>' +
    '<input type="number" id="setInterval" min="300" step="300" style="width:140px">' +
    '<div class="small faint" style="margin-top:4px">How often prices &amp; players of tracked/wishlisted games are sampled. 3600 = hourly.</div></div>' +
    '<button class="btn primary" style="margin-top:14px" id="setSave">Save settings</button></div>' +

    '<div class="card"><h3>🔑 Steam Web API key <span class="small faint">(optional)</span></h3>' +
    '<p class="small muted">SteamIO works fully without a key. A key only enables a fresher app-index sync via the official Store Service.</p>' +
    '<div class="f-group" style="margin-top:8px"><label class="f-label">API key</label>' +
    '<input type="password" id="setKey" placeholder="Paste key to update — leave empty to keep current"></div>' +
    '<p class="small faint" style="margin-top:6px" id="keyState"></p>' +
    '<a class="small" id="keyLink" target="_blank" rel="noopener">Get a free key on steamcommunity.com ↗</a></div>' +

    '<div class="card"><h3>🖥️ Server status</h3><div id="setStatus" class="small"></div></div>' +

    '<div class="card"><h3>🧰 Data &amp; maintenance</h3>' +
    '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
    '<button class="btn" id="btnRefreshAll">🔄 Refresh catalog now</button>' +
    '<button class="btn" id="btnSyncList">📚 Re-sync app index</button>' +
    '<button class="btn" id="btnClearCache">🧹 Clear API cache</button></div>' +
    '<h3 style="margin-top:18px">📤 Export statistics (CSV)</h3>' +
    '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
    '<a class="btn" href="/api/export/csv?dataset=prices">Price history</a>' +
    '<a class="btn" href="/api/export/csv?dataset=players">Player snapshots</a>' +
    '<a class="btn" href="/api/export/csv?dataset=wishlist">Wishlist</a></div>' +
    '<div class="small faint" style="margin-top:8px">The database lives in the <span class="mono">data/</span> folder next to the app. Copy it to back up or move your history.</div></div>' +

    "</div>";

  var s, countries;
  try {
    [s, countries] = await Promise.all([API.get("/api/settings"), API.get("/api/countries")]);
  } catch (e) { el.insertAdjacentHTML("beforeend", errorState(e.message)); return; }

  var sel = $("#setCountry", el);
  sel.innerHTML = countries.countries.map(function (c) {
    return '<option value="' + c[0] + '"' + (c[0] === s.country ? " selected" : "") + ">" +
      esc(c[1]) + " (" + c[2] + ")</option>";
  }).join("");
  $("#setTheme", el).value = s.theme;
  $("#setInterval", el).value = s.snapshot_interval;
  $("#keyState", el).textContent = s.steam_api_key_set
    ? "A key is configured (" + s.steam_api_key + ")."
    : "No key configured — everything works fine without one.";
  $("#keyLink", el).href = s.api_key_url;

  $("#setSave", el).addEventListener("click", async function () {
    try {
      var body = {
        country: sel.value,
        theme: $("#setTheme", el).value,
        snapshot_interval: $("#setInterval", el).value || "3600",
      };
      var key = $("#setKey", el).value.trim();
      if (key) body.steam_api_key = key;
      await API.post("/api/settings", body);
      App.toast("Settings saved", "success");
      if (body.theme) App.applyTheme(body.theme);
      App.state.currency = (countries.countries.find(function (c) { return c[0] === sel.value; }) || [])[2] || "EUR";
      if (key) {
        App.toast("Re-syncing app index with new key…");
        API.post("/api/sync/applist");
      }
    } catch (e) { App.toast(e.message, "error"); }
  });

  $("#btnRefreshAll", el).addEventListener("click", async function () {
    await API.post("/api/refresh/all");
    App.toast("Catalog refresh started — check Most Played in a minute", "success");
  });
  $("#btnSyncList", el).addEventListener("click", async function () {
    await API.post("/api/sync/applist");
    App.toast("App index re-sync started in background", "success");
  });
  $("#btnClearCache", el).addEventListener("click", async function () {
    await API.post("/api/cache/clear");
    App.toast("API cache cleared", "success");
  });

  var st = await API.get("/api/status").catch(function () { return null; });
  if (st) {
    $("#setStatus", el).innerHTML =
      "<div class='kv'><dt>Version</dt><dd>SteamIO v" + esc(st.version) + "</dd>" +
      "<dt>Uptime</dt><dd>" + Math.floor(st.uptime_s / 60) + " min</dd>" +
      "<dt>Database size</dt><dd>" + (st.db_bytes / 1048576).toFixed(1) + " MB</dd>" +
      "<dt>Apps indexed</dt><dd>" + fmtNum(st.counts.apps) + "</dd>" +
      "<dt>Catalog entries</dt><dd>" + fmtNum(st.counts.catalog) + "</dd>" +
      "<dt>Price points</dt><dd>" + fmtNum(st.counts.price_points) + "</dd>" +
      "<dt>Player snapshots</dt><dd>" + fmtNum(st.counts.player_points) + "</dd>" +
      "<dt>Background jobs</dt><dd>" + st.scheduler.threads_alive + " running · " + st.scheduler.queue + " queued</dd>" +
      "<dt>API requests</dt><dd>" + fmtNum(st.api.requests) + " total · " + fmtNum(st.api.cache_hits) + " served from cache</dd>" +
      "<dt>API errors</dt><dd>" + fmtNum(st.api.errors) + "</dd>" +
      "<dt>App index synced</dt><dd>" + (st.applist_synced ? "yes" : "in progress…") + "</dd></div>" +
      (st.api.recent_errors.length
        ? '<details style="margin-top:10px"><summary class="small muted">Recent API errors (' + st.api.recent_errors.length + ')</summary>' +
          '<div class="mono small" style="margin-top:6px">' + st.api.recent_errors.map(function (e) {
            return "<div>" + esc(e.source) + ": " + esc(e.message) + "</div>";
          }).join("") + "</div></details>"
        : "");
  } else {
    $("#setStatus", el).innerHTML = '<span style="color:var(--danger)">Server unreachable</span>';
  }
};

/* =========================================================================
   GAME DETAIL
   ========================================================================= */

Views.game = async function (el, params) {
  var appid = parseInt(params[0], 10);
  if (!appid) { el.innerHTML = errorState("Invalid App ID"); return; }

  el.innerHTML = skeletons(2) + '<div class="grid cols-3" style="margin-top:14px">' + skeletons(3) + "</div>";
  var g;
  try { g = await API.get("/api/game/" + appid); }
  catch (e) { el.innerHTML = errorState(e.message); return; }

  API.post("/api/appviewed/" + appid).catch(function () {});
  var d = g.details;
  var isWl = App.wlSet.has(appid);
  var heroStyle = d.header_image
    ? ' style="background-image:url(' + esc(d.header_image) + ')"' : "";

  var priceBlock;
  if (d.is_free) {
    priceBlock = '<div class="big-price" style="color:var(--accent2)">Free to Play</div>';
  } else if (d.price_final !== null && d.price_final !== undefined) {
    priceBlock = '<div class="big-price">' +
      (d.discount_pct > 0 ? '<span class="disc-tag" style="font-size:15px">-' + d.discount_pct + "%</span> " : "") +
      fmtPrice(d.price_final, d.currency) +
      (d.discount_pct > 0 ? ' <s class="faint" style="font-size:14px">' + fmtPrice(d.price_initial, d.currency) + "</s>" : "") +
      "</div>";
  } else {
    priceBlock = '<div class="big-price faint">Price unavailable</div>' +
      '<div class="small faint">Not purchasable in your selected country, or data not yet cached.</div>';
  }

  var lowBlock = g.recorded_low !== null
    ? '<div class="big-price" style="font-size:17px">' + fmtPrice(g.recorded_low, d.currency) + "</div>" +
      '<div class="small faint">lowest price recorded by SteamIO since ' + timeAgo(g.recorded_since) +
      " (" + fmtNum(g.recorded_count) + " samples)</div>"
    : '<div class="small faint">No price history recorded yet — SteamIO starts sampling this game now that you opened it. Add it to your wishlist for hourly checks.</div>';

  el.innerHTML =
    '<div class="game-hero"><div class="hero-bg"' + heroStyle + "></div>" +
    '<div class="hero-inner"><img class="capsule" src="' + esc(d.header_image || "") + '" alt="">' +
    '<div class="hero-info"><h1>' + esc(d.name || "App " + appid) + "</h1>" +
    '<div class="hero-meta">' +
    "<span>AppID <b class='mono'>" + appid + "</b></span>" +
    "<span>" + esc((d.developers || []).join(", ") || "Developer unknown") + "</span>" +
    (d.release_date ? "<span>Released <b>" + esc(d.release_date) + "</b></span>" : "") +
    "<span>" + deckHtml(g.deck) + "</span>" +
    (d.rating_pct ? "<span>👍 <b>" + d.rating_pct + "%</b> (" + fmtNum(d.review_count) + " reviews)</span>" : "") +
    "</div>" +
    (d.genres && d.genres.length
      ? '<div style="margin-top:8px">' + d.genres.slice(0, 7).map(function (x) { return '<span class="chip acc">' + esc(x) + "</span>"; }).join("") + "</div>" : "") +
    (d.short_description ? '<div class="hero-desc">' + esc(d.short_description) + "</div>" : "") +
    '<div class="hero-actions">' +
    '<a class="btn primary" target="_blank" rel="noopener" href="https://store.steampowered.com/app/' + appid + '">Open on Steam ↗</a>' +
    '<button class="btn' + (isWl ? "" : " primary") + '" id="gWl">' + (isWl ? "♥ In wishlist" : "♡ Add to wishlist") + "</button>" +
    '<button class="btn" id="gTrack">📌 Track statistics</button>' +
    '<button class="btn" id="gRefresh">↻ Refresh data</button>' +
    '<button class="btn" id="gRegions">🌍 Regional prices</button>' +
    "</div></div></div></div>" +

    '<div class="grid cols-3">' +
    '<div class="card"><h3>💰 Current price</h3>' + priceBlock +
    (d.metacritic ? '<div class="small muted" style="margin-top:8px">Metacritic: <b>' + d.metacritic + "</b></div>" : "") + "</div>" +
    '<div class="card"><h3>🏷️ Lowest recorded price</h3>' + lowBlock + "</div>" +
    '<div class="card"><h3>👥 Players</h3><div class="grid cols-3" style="gap:6px">' +
    '<div><div class="stat-label">Now</div><div class="stat-value" style="font-size:19px">' + fmtNum(g.current_players) + "</div></div>" +
    '<div><div class="stat-label">Rank last week</div><div class="stat-value" style="font-size:19px">' + (g.last_week_rank || "–") + "</div></div>" +
    '<div><div class="stat-label">All-time peak</div><div class="stat-value" style="font-size:19px" id="gAllTime">' +
    (g.all_time_peak ? fmtNum(g.all_time_peak) : '<span class="faint">…</span>') + "</div></div></div>" +
    '<div class="small faint" style="margin-top:6px">' + fmtNum(g.snapshots_count) + " snapshots stored locally</div></div></div>" +

    '<div style="margin-top:16px">' + rangeTabsHtml("gRange", ["24h", "7d", "30d", "all"], "30d") + "</div>" +
    '<div style="margin-top:12px" id="gPlayerChart">' + skeletons(1) + "</div>" +
    '<div style="margin-top:14px" id="gPriceChart"></div>' +

    '<div class="grid cols-2" style="margin-top:16px">' +
    '<div class="card"><h3>📋 Game information</h3><dl class="kv">' +
    "<dt>Steam AppID</dt><dd class='mono'>" + appid + "</dd>" +
    "<dt>Type</dt><dd>" + esc(d.type || "–") + "</dd>" +
    "<dt>Developer</dt><dd>" + esc((d.developers || []).join(", ") || "–") + "</dd>" +
    "<dt>Publisher</dt><dd>" + esc((d.publishers || []).join(", ") || "–") + "</dd>" +
    "<dt>Release date</dt><dd>" + esc(d.release_date || "–") + "</dd>" +
    "<dt>Platforms</dt><dd>" + platformsHtml(d.platforms) + "</dd>" +
    "<dt>Languages</dt><dd>" + (d.language_count || "–") + " supported " +
    (d.languages && d.languages.length
      ? '<details style="display:inline"><summary class="small" style="cursor:pointer">show list</summary><div class="small muted" style="margin-top:6px">' +
        d.languages.map(esc).join(" · ") + "</div></details>" : "") + "</dd>" +
    "<dt>Metacritic</dt><dd>" + (d.metacritic || "–") + "</dd>" +
    "<dt>Steam rating</dt><dd>" + (d.rating_pct ? d.rating_pct + "% — " + esc(d.rating_label || "") : "–") + "</dd>" +
    "<dt>Store link</dt><dd><a target='_blank' rel='noopener' href='https://store.steampowered.com/app/" + appid + "'>store.steampowered.com/app/" + appid + "</a></dd>" +
    "</dl>" +
    (d.categories && d.categories.length
      ? '<div style="margin-top:10px">' + d.categories.slice(0, 14).map(function (c) { return '<span class="chip">' + esc(c) + "</span>"; }).join("") + "</div>" : "") +
    "</div>" +
    '<div class="card"><h3>📰 Recent updates &amp; news</h3><div id="gNews" class="small">' + skeletons(3, "row-skel") + "</div></div>" +
    "</div>" +

    (d.screenshots && d.screenshots.length
      ? '<h3 style="margin:18px 0 10px">🖼️ Screenshots</h3><div class="screens">' +
        d.screenshots.map(function (s) { return '<img loading="lazy" src="' + esc(s) + '">'; }).join("") + "</div>"
      : "") +

    '<div style="display:flex;gap:8px;margin-top:18px;flex-wrap:wrap">' +
    '<a class="btn" href="/api/export/csv?dataset=players&appid=' + appid + '">⬇ Export player data (CSV)</a>' +
    '<a class="btn" href="/api/export/csv?dataset=prices&appid=' + appid + '">⬇ Export price data (CSV)</a>' +
    '<a class="btn" href="#/charts?appid=' + appid + '">📈 View in Charts</a>' +
    '<a class="btn" href="#/compare?a=' + appid + '">⚖ Compare with…</a></div>';

  bindCards(el); markWishlist(el);

  $("#gWl", el).addEventListener("click", async function () {
    try {
      if (isWl) { await API.del("/api/wishlist/" + appid); App.toast("Removed from wishlist"); }
      else { await API.post("/api/wishlist", { appid: appid }); App.toast("Added — price will be monitored hourly", "success"); }
      await App.refreshWlSet();
      App.route();
    } catch (e) { App.toast(e.message, "error"); }
  });
  $("#gTrack", el).addEventListener("click", async function () {
    try {
      await API.post("/api/track/" + appid);
      App.toast("Tracking statistics for this game", "success");
    } catch (e) { App.toast(e.message, "error"); }
  });
  $("#gRefresh", el).addEventListener("click", async function () {
    var btn = $("#gRefresh", el);
    btn.disabled = true; btn.textContent = "Refreshing…";
    try {
      await API.get("/api/game/" + appid + "/refresh");
      App.toast("Data refreshed", "success");
      App.route();
    } catch (e) { App.toast(e.message, "error"); btn.disabled = false; btn.textContent = "↻ Refresh data"; }
  });
  $("#gRegions", el).addEventListener("click", function () { showRegions(appid, d.currency); });

  $$("#gRange button", el).forEach(function (b) {
    b.addEventListener("click", function () {
      $$("#gRange button", el).forEach(function (x) { x.classList.remove("active"); });
      b.classList.add("active");
      loadPlayerChart(appid, b.dataset.r);
    });
  });

  async function loadPlayerChart(id, range) {
    var wrap = $("#gPlayerChart", el);
    wrap.innerHTML = skeletons(1);
    var r = await API.get("/api/game/" + id + "/players?range=" + range).catch(function () { return null; });
    if (!r) { wrap.innerHTML = errorState("Could not load player data"); return; }
    var pts = r.series.length ? r.series : r.daily.map(function (x) { return { t: x.t, v: x.v }; });
    wrap.innerHTML = chartBox("Concurrent players — " + ({ "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days", "all": "all recorded history" }[range]), 280, "gPC");
    chartsReg().push(new SteamCharts.LineChart($("#gPC", el), {
      series: [{ name: "Players", color: "#4cc2ff", points: pts }],
      valueFmt: fmtNum,
    }));
    if (!pts.length) {
      wrap.insertAdjacentHTML("beforeend",
        '<div class="note" style="margin-top:10px"><b>History builds from here.</b> Every visit to this page and every hourly refresh (for wishlisted/tracked games) adds data points. Public monthly history from steamcharts.com is merged automatically when available.</div>');
    }
  }
  loadPlayerChart(appid, "30d");

  (async function () {
    var h = await API.get("/api/game/" + appid + "/history").catch(function () { return null; });
    if (!h) return;
    if (h.all_time_peak) {
      var at = $("#gAllTime", el);
      if (at) at.textContent = fmtNum(h.all_time_peak);
    }
    if (h.monthly && h.monthly.length) {
      $("#gPlayerChart", el).insertAdjacentHTML("afterend",
        '<div style="margin-top:14px" id="gMonthly">' + chartBox("Monthly peak players (public history)", 240, "gMB") + "</div>");
      chartsReg().push(new SteamCharts.BarChart($("#gMB", el), {
        groups: h.monthly.slice(-24).map(function (m) {
          return { label: m.t, values: [{ v: m.peak || 0, color: "#4cc2ff" }] };
        }),
      }));
    }
  })();

  (async function () {
    var p = await API.get("/api/game/" + appid + "/prices").catch(function () { return null; });
    var wrap = $("#gPriceChart", el);
    if (!p || !p.series.length) { wrap.innerHTML = ""; return; }
    wrap.innerHTML = chartBox("Recorded price history (" + (p.series[p.series.length - 1].currency || "") + ")", 220, "gPriC");
    chartsReg().push(new SteamCharts.LineChart($("#gPriC", el), {
      series: [{ name: "Price", color: "#34d399", points: p.series.map(function (x) { return { t: x.t, v: (x.final || 0) / 100 }; }) }],
      valueFmt: function (v) { return v.toFixed(2); },
    }));
  })();

  (async function () {
    var n = await API.get("/api/game/" + appid + "/news").catch(function () { return null; });
    var wrap = $("#gNews", el);
    if (!n || !n.news.length) {
      wrap.innerHTML = '<span class="faint">No news found for this game.</span>';
      return;
    }
    wrap.innerHTML = n.news.map(function (item) {
      return '<div style="padding:8px 0;border-bottom:1px solid var(--border)">' +
        '<a href="' + esc(item.url) + '" target="_blank" rel="noopener"><b>' + esc(item.title) + "</b></a>" +
        '<div class="faint small">' + esc(item.feed || "") + " · " + timeAgo(item.date) + "</div>" +
        '<div class="muted small" style="margin-top:3px">' + esc((item.contents || "").slice(0, 180)) + "…</div></div>";
    }).join("");
  })();

  async function showRegions(id, homeCurrency) {
    App.modal(
      "<h2>🌍 Regional price comparison</h2>",
      skeletons(4, "row-skel"),
      '<button class="btn" data-close>Close</button>');
    var r = await API.get("/api/game/" + id + "/regions").catch(function (e) { return { error: e.message }; });
    if (r.error) { App.modal("<h2>Regional prices</h2>", errorState(r.error), ""); return; }
    var body = '<p class="small muted" style="margin-bottom:10px">Prices in local Steam currencies, sorted cheapest first. Relative column compares against your country (' + esc((r.home_cc || "").toUpperCase()) + ").</p>" +
      '<div class="table-wrap"><table class="tbl"><thead><tr><th>Country</th><th>Currency</th><th class="num">Price</th><th class="num">Discount</th><th class="num">vs home</th></tr></thead><tbody>' +
      r.regions.map(function (x) {
        var cur = x.price_final === null ? "–" : fmtPrice(x.price_final, x.currency);
        return "<tr" + (x.cc === r.home_cc ? ' style="background:var(--accent-soft)"' : "") + "><td>" + esc(x.country) + "</td>" +
          "<td class='mono small'>" + esc(x.currency) + "</td>" +
          "<td class='num'><b>" + cur + "</b></td>" +
          "<td class='num'>" + (x.discount_pct ? "-" + x.discount_pct + "%" : "–") + "</td>" +
          "<td class='num'>" + (x.rel_pct === null ? "–" : (x.rel_pct > 0 ? "+" : "") + x.rel_pct + "%") + "</td></tr>";
      }).join("") + "</tbody></table></div>" +
      '<p class="small faint" style="margin-top:8px">Currency conversion between countries is not applied — each price is shown in its own local currency, exactly as Steam sells it there.</p>';
    App.modal("<h2>🌍 Regional price comparison</h2>", body, '<button class="btn" data-close>Close</button>');
  }
};
