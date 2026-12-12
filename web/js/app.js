/* SteamIO — app shell: routing, global search, theme, notifications,
   setup wizard, toasts, modal, reusable game picker. */

window.AppState = {
  view: null,
  currency: "EUR",
};

var App = {
  wlSet: new Set(),

  /* ---------------- routing ---------------- */

  parseHash() {
    var h = location.hash.replace(/^#\/?/, "");
    var q = {};
    var qIdx = h.indexOf("?");
    if (qIdx >= 0) {
      var sp = new URLSearchParams(h.slice(qIdx + 1));
      sp.forEach(function (v, k) { q[k] = v; });
      h = h.slice(0, qIdx);
    }
    var parts = h.split("/").filter(Boolean);
    return { route: parts[0] || "home", params: parts.slice(1), query: q };
  },

  async route() {
    destroyCharts();
    var r = this.parseHash();
    var el = document.getElementById("view");
    var viewName = r.route === "game" ? "game" : r.route;
    this.state = { view: viewName, params: r.params, query: r.query };

    $$(".nav a").forEach(function (a) {
      a.classList.toggle("active", a.dataset.view === viewName);
    });
    document.getElementById("sidebar").classList.remove("open");

    var fn = Views[viewName] || Views.home;
    try {
      await fn(el, viewName === "game" ? r.params : r.query);
    } catch (e) {
      el.innerHTML = errorState(e.message);
    }
    window.scrollTo(0, 0);
  },

  /* ---------------- theme ---------------- */

  applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("steamio-theme", theme); } catch (e) {}
  },

  toggleTheme() {
    var cur = document.documentElement.getAttribute("data-theme");
    var next = cur === "dark" ? "light" : "dark";
    this.applyTheme(next);
    API.post("/api/settings", { theme: next }).catch(function () {});
    this.route();
  },

  /* ---------------- toasts / modal ---------------- */

  toast(msg, kind) {
    var box = document.getElementById("toasts");
    var t = document.createElement("div");
    t.className = "toast" + (kind ? " " + kind : "");
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(function () {
      t.style.opacity = "0";
      t.style.transition = "opacity .3s";
      setTimeout(function () { t.remove(); }, 320);
    }, 3600);
  },

  modal(titleHtml, bodyHtml, footHtml) {
    var ov = document.getElementById("modalOverlay");
    ov.innerHTML =
      '<div class="modal"><div class="m-head">' + titleHtml + "</div>" +
      '<div class="m-body">' + bodyHtml + "</div>" +
      (footHtml !== null ? '<div class="m-foot">' + (footHtml || "") + "</div>" : "") +
      "</div>";
    ov.classList.remove("hidden");
    $$("[data-close]", ov).forEach(function (b) {
      b.addEventListener("click", App.closeModal);
    });
    ov.onclick = function (ev) { if (ev.target === ov) App.closeModal(); };
  },

  closeModal() {
    var ov = document.getElementById("modalOverlay");
    ov.classList.add("hidden");
    ov.innerHTML = "";
    ov.onclick = null;
  },

  /* ---------------- wishlist state ---------------- */

  refreshWlSet: async function () {
    try {
      var d = await API.get("/api/wishlist");
      this.wlSet = new Set(d.wishlist.map(function (g) { return g.appid; }));
      this.updateBell();
    } catch (e) {}
  },

  /* ---------------- global search ---------------- */

  initSearch() {
    var input = document.getElementById("globalSearch");
    var drop = document.getElementById("acDropdown");
    var timer = null;
    var selIdx = -1;

    function close() { drop.classList.remove("hidden"); drop.innerHTML = ""; drop.style.display = "none"; }

    async function run() {
      var q = input.value.trim();
      if (q.length < 2) { close(); return; }
      var d;
      try { d = await API.get("/api/search?q=" + encodeURIComponent(q) + "&limit=12"); }
      catch (e) { return; }
      if (input.value.trim() !== q) return;
      if (!d.results.length) {
        drop.style.display = "block";
        drop.classList.remove("hidden");
        drop.innerHTML = '<div class="ac-empty">No games named “' + SteamCharts.escapeHtml(q) + '” found in the index. Try the full name.</div>';
        return;
      }
      drop.style.display = "block";
      drop.classList.remove("hidden");
      drop.innerHTML = d.results.map(function (r, i) {
        var price = r.is_free ? '<span class="price-free">Free</span>'
          : (r.price_final !== null && r.price_final !== undefined
            ? (r.discount_pct > 0 ? '<span class="disc-tag">-' + r.discount_pct + "%</span> " : "") + fmtPrice(r.price_final, r.currency)
            : '<span class="faint">not cached yet</span>');
        return '<div class="ac-item" data-i="' + i + '">' +
          '<img src="' + (r.header_image || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>') + '" alt="">' +
          '<div class="ac-name"><b>' + SteamCharts.escapeHtml(r.name) + "</b>" +
          '<span class="ac-meta">AppID ' + r.appid + " · " + price + "</span></div></div>";
      }).join("");
      $$(".ac-item", drop).forEach(function (item) {
        item.addEventListener("mousedown", function (ev) {
          ev.preventDefault();
          var r = d.results[parseInt(item.dataset.i, 10)];
          input.value = r.name;
          close();
          location.hash = "#/game/" + r.appid;
        });
      });
    }

    input.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(run, 180);
    });
    input.addEventListener("keydown", function (ev) {
      var items = $$(".ac-item", drop);
      if (!items.length) {
        if (ev.key === "Enter" && input.value.trim().length >= 2) {
          location.hash = "#/games?q=" + encodeURIComponent(input.value.trim());
        }
        return;
      }
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        selIdx = ev.key === "ArrowDown"
          ? Math.min(items.length - 1, selIdx + 1) : Math.max(0, selIdx - 1);
        items.forEach(function (it, i) { it.classList.toggle("sel", i === selIdx); });
      } else if (ev.key === "Enter") {
        var pick = selIdx >= 0 ? items[selIdx] : items[0];
        pick.dispatchEvent(new Event("mousedown"));
      } else if (ev.key === "Escape") { close(); }
    });
    document.addEventListener("click", function (ev) {
      if (!ev.target.closest(".search-wrap")) close();
    });
  },

  /* ---------------- reusable game picker (views) ---------------- */

  attachGamePicker(input, onPick) {
    var drop = document.createElement("div");
    drop.className = "ac-dropdown hidden";
    drop.style.left = "0";
    drop.style.right = "0";
    input.parentElement.style.position = "relative";
    input.parentElement.appendChild(drop);
    var timer = null;

    async function run() {
      var q = input.value.trim();
      if (q.length < 2) { drop.classList.add("hidden"); return; }
      var d;
      try { d = await API.get("/api/search?q=" + encodeURIComponent(q) + "&limit=8"); }
      catch (e) { return; }
      if (!d.results.length) {
        drop.classList.remove("hidden");
        drop.innerHTML = '<div class="ac-empty">No matches. SteamIO fetches full details the first time you open a game — try searching the exact name.</div>';
        return;
      }
      drop.classList.remove("hidden");
      drop.innerHTML = d.results.map(function (r) {
        return '<div class="ac-item" data-appid="' + r.appid + '" data-name="' + SteamCharts.escapeHtml(r.name) + '">' +
          '<img src="' + (r.header_image || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>') + '">' +
          '<div class="ac-name"><b>' + SteamCharts.escapeHtml(r.name) + "</b>" +
          '<span class="ac-meta">AppID ' + r.appid + "</span></div></div>";
      }).join("");
      $$(".ac-item", drop).forEach(function (item) {
        item.addEventListener("mousedown", function (ev) {
          ev.preventDefault();
          drop.classList.add("hidden");
          input.value = item.dataset.name;
          onPick({ appid: parseInt(item.dataset.appid, 10), name: item.dataset.name });
        });
      });
    }

    input.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(run, 180);
    });
    input.addEventListener("blur", function () {
      setTimeout(function () { drop.classList.add("hidden"); }, 200);
    });
    input.addEventListener("focus", function () { if (input.value.trim().length >= 2) run(); });
  },

  /* ---------------- notifications ---------------- */

  async updateBell() {
    var d = await API.get("/api/notifications").catch(function () { return null; });
    if (!d) return;
    var badge = document.getElementById("bellBadge");
    if (d.unread > 0) {
      badge.textContent = d.unread > 99 ? "99+" : d.unread;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
    this._notifs = d;
  },

  toggleNotifPanel() {
    var p = document.getElementById("notifPanel");
    if (!p.classList.contains("hidden")) { p.classList.add("hidden"); return; }
    var d = this._notifs || { notifications: [] };
    p.innerHTML =
      '<div class="notif-head"><span>Notifications</span>' +
      '<button class="btn" id="notifClear" style="padding:4px 10px;font-size:12px">Mark all read</button></div>' +
      (d.notifications.length
        ? d.notifications.map(function (n) {
          return '<div class="notif-item" style="' + (n.read ? "opacity:.55" : "") + '">' +
            '<div>' + SteamCharts.escapeHtml(n.message) + "</div>" +
            '<div class="n-time">' + timeAgo(n.ts) + " · " + SteamCharts.escapeHtml(n.kind) + "</div>" +
            (n.appid ? '<div style="margin-top:4px"><a class="small" href="#/game/' + n.appid + '">Open game page →</a></div>' : "") +
            "</div>";
        }).join("")
        : '<div class="notif-item muted">No notifications yet. SteamIO will notify you when wishlisted games drop in price or reach your target.</div>');
    p.classList.remove("hidden");
    document.getElementById("notifClear").addEventListener("click", async function () {
      await API.post("/api/notifications/read");
      App.updateBell();
      p.classList.add("hidden");
    });
  },

  /* ---------------- setup wizard ---------------- */

  async maybeWizard() {
    var s = await API.get("/api/settings").catch(function () { return null; });
    if (!s || s.setup_done) return;
    var countries = await API.get("/api/countries").catch(function () {
      return { countries: [["sk", "Slovakia", "EUR"]] };
    });

    var step = 0;
    var chosen = { country: "sk", theme: "dark", key: "" };

    function render() {
      var steps = '<div class="wiz-steps">' + [0, 1, 2].map(function (i) {
        return '<span class="' + (i <= step ? "done" : "") + '"></span>';
      }).join("") + "</div>";
      var body = "";
      if (step === 0) {
        body = "<p>Welcome to <b>SteamIO</b> — your personal Steam data dashboard. " +
          "Three quick questions and you are ready to go.</p>" +
          '<div class="f-group" style="margin-top:14px"><label class="f-label">Which country are you in? (sets your Steam currency)</label>' +
          '<select id="wizCountry">' + countries.countries.map(function (c) {
            return '<option value="' + c[0] + '"' + (c[0] === "sk" ? " selected" : "") + ">" +
              SteamCharts.escapeHtml(c[1]) + " (" + c[2] + ")</option>";
          }).join("") + "</select></div>";
      } else if (step === 1) {
        body = "<p>SteamIO records <b>price history and player statistics itself</b>, starting now. " +
          "Wishlisted games are checked hourly; any game you open is sampled immediately.</p>" +
          '<div class="f-group" style="margin-top:14px"><label class="f-label">Theme</label><select id="wizTheme">' +
          '<option value="dark">Dark (recommended)</option><option value="light">Light</option></select></div>';
      } else {
        body = "<p>Optional: a <b>Steam Web API key</b> speeds up the game index refresh. " +
          "Everything works without one — you can add it later in Settings.</p>" +
          '<div class="f-group" style="margin-top:14px"><label class="f-label">Steam Web API key (optional)</label>' +
          '<input type="password" id="wizKey" placeholder="Leave empty to skip">' +
          '<div class="small faint" style="margin-top:6px">Get one at steamcommunity.com/dev/apikey</div></div>';
      }
      App.modal("<h2>🚀 Welcome to SteamIO</h2>" + steps, body,
        (step > 0 ? '<button class="btn" id="wizBack">Back</button>' : "") +
        '<button class="btn primary" id="wizNext">' + (step === 2 ? "Finish" : "Next") + "</button>");

      var next = document.getElementById("wizNext");
      if (document.getElementById("wizBack")) {
        document.getElementById("wizBack").addEventListener("click", function () { step--; render(); });
      }
      next.addEventListener("click", async function () {
        if (step === 0) chosen.country = document.getElementById("wizCountry").value;
        if (step === 1) chosen.theme = document.getElementById("wizTheme").value;
        if (step === 2) {
          chosen.key = (document.getElementById("wizKey").value || "").trim();
          var currency = (countries.countries.find(function (c) { return c[0] === chosen.country; }) || [])[2] || "EUR";
          var body = {
            country: chosen.country, currency: currency,
            theme: chosen.theme, setup_done: true,
          };
          if (chosen.key) body.steam_api_key = chosen.key;
          try { await API.post("/api/settings", body); } catch (e) {}
          App.applyTheme(chosen.theme);
          AppState.currency = currency;
          App.closeModal();
          App.toast("Setup complete — welcome aboard!", "success");
          App.route();
          return;
        }
        step++;
        render();
      });
    }
    render();
  },

  /* ---------------- init ---------------- */

  async init() {
    try { this.applyTheme(localStorage.getItem("steamio-theme") || "dark"); } catch (e) {}

    document.getElementById("themeBtn").addEventListener("click", this.toggleTheme.bind(this));
    document.getElementById("bellBtn").addEventListener("click", this.toggleNotifPanel.bind(this));
    document.getElementById("menuBtn").addEventListener("click", function () {
      document.getElementById("sidebar").classList.toggle("open");
    });
    document.addEventListener("click", function (ev) {
      if (!ev.target.closest("#bellBtn") && !ev.target.closest("#notifPanel")) {
        document.getElementById("notifPanel").classList.add("hidden");
      }
    });

    this.initSearch();
    window.addEventListener("hashchange", this.route.bind(this));

    API.get("/api/settings").then(function (s) {
      AppState.currency = s.currency || "EUR";
      if (s.theme && !localStorage.getItem("steamio-theme")) App.applyTheme(s.theme);
    }).catch(function () {});

    await this.refreshWlSet();
    await this.route();
    this.maybeWizard();
    this.watchServer();

    setInterval(this.updateBell.bind(this), 60000);
    setInterval(this.refreshWlSet.bind(this), 300000);
  },

  watchServer() {
    var dot = document.getElementById("serverDot");
    var label = document.getElementById("serverState");
    var ver = document.getElementById("sideVersion");
    async function ping() {
      try {
        var st = await API.get("/api/status");
        dot.className = "server-dot online";
        label.textContent = "Server online";
        ver.textContent = "v" + st.version + " · " + fmtNum(st.counts.apps) + " apps indexed";
      } catch (e) {
        dot.className = "server-dot offline";
        label.textContent = "Server offline";
        ver.textContent = "";
      }
    }
    ping();
    setInterval(ping, 30000);
  },
};

window.addEventListener("DOMContentLoaded", function () {
  App.init();
});
