/* ==========================================================================
   SteamIO charts — a small dependency-free canvas chart library.
   Supports: multi-series line/area charts with crosshair tooltip,
   grouped bar charts, and sparklines. HiDPI + resize aware.
   ========================================================================== */

(function () {
  "use strict";

  var PALETTE = ["#4cc2ff", "#34d399", "#fbbf24", "#f472b6", "#a78bfa", "#f87171"];

  function fmtNum(n) {
    if (n === null || n === undefined || isNaN(n)) return "–";
    if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + "k";
    return Math.round(n).toLocaleString("en-US");
  }

  function parseTime(v) {
    if (typeof v === "number") return v * 1000;
    var d = Date.parse(v.length === 7 ? v + "-01" : v);
    return isNaN(d) ? null : d;
  }

  function fmtTime(ms, span) {
    var d = new Date(ms);
    if (span < 36 * 3600e3)
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (span < 90 * 24 * 3600e3)
      return d.toLocaleDateString([], { month: "short", day: "numeric" });
    return d.toLocaleDateString([], { month: "short", year: "numeric" });
  }

  function niceTicks(min, max, count) {
    if (min === max) { min -= 1; max += 1; }
    var span = max - min;
    var step = Math.pow(10, Math.floor(Math.log(span / count) / Math.LN10));
    var err = (span / count) / step;
    if (err >= 7.5) step *= 10;
    else if (err >= 3.5) step *= 5;
    else if (err >= 1.5) step *= 2;
    var ticks = [];
    var v = Math.ceil(min / step) * step;
    for (; v <= max + step * 0.001; v += step) ticks.push(v);
    return ticks;
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function setupCanvas(canvas) {
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.parentElement.getBoundingClientRect();
    var w = Math.max(rect.width, 60);
    var h = canvas.getAttribute("data-h");
    h = h ? parseInt(h, 10) : Math.max(rect.height || 260, 120);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }

  // ---------------------------------------------------------------- LineChart

  function LineChart(canvas, opts) {
    this.canvas = canvas;
    this.opts = opts || {};
    this.series = (opts.series || []).filter(function (s) {
      return s.points && s.points.length;
    }).map(function (s, i) {
      return {
        name: s.name || "Series " + (i + 1),
        color: s.color || PALETTE[i % PALETTE.length],
        points: s.points.slice().sort(function (a, b) { return a.t - b.t; }),
      };
    });
    this.valueFmt = opts.valueFmt || fmtNum;
    this.area = opts.area !== false;
    this._draw();
    this._bind();
    if (window.ResizeObserver) {
      var self = this;
      this.ro = new ResizeObserver(function () { self._draw(); });
      this.ro.observe(canvas.parentElement);
    }
  }

  LineChart.prototype.destroy = function () {
    if (this.ro) this.ro.disconnect();
    if (this._move) {
      this.canvas.removeEventListener("mousemove", this._move);
      this.canvas.removeEventListener("mouseleave", this._leave);
    }
  };

  LineChart.prototype._pad = function () {
    return { l: 58, r: 14, t: 12, b: 26 };
  };

  LineChart.prototype._bounds = function () {
    var min = Infinity, max = -Infinity, tmin = Infinity, tmax = -Infinity;
    this.series.forEach(function (s) {
      s.points.forEach(function (p) {
        var v = p.v, t = parseTime(p.t);
        if (v === null || t === null) return;
        if (v < min) min = v;
        if (v > max) max = v;
        if (t < tmin) tmin = t;
        if (t > tmax) tmax = t;
      });
    });
    if (min === Infinity) return null;
    if (min > 0) min = 0;
    if (max === min) max = min + 1;
    return { min: min, max: max, tmin: tmin, tmax: tmax };
  };

  LineChart.prototype._draw = function () {
    var cv = this.canvas;
    var c = setupCanvas(cv);
    var ctx = c.ctx, W = c.w, H = c.h;
    var pad = this._pad();
    var b = this._bounds();
    ctx.clearRect(0, 0, W, H);

    var grid = cssVar("--border") || "#233047";
    var muted = cssVar("--faint") || "#5c6b82";
    var panel = cssVar("--panel") || "#121826";

    if (!b) {
      ctx.fillStyle = muted;
      ctx.font = "13px " + cssVar("--font");
      ctx.textAlign = "center";
      ctx.fillText("No data recorded yet", W / 2, H / 2);
      return;
    }

    var x = function (t) {
      return pad.l + (t - b.tmin) / (b.tmax - b.tmin || 1) * (W - pad.l - pad.r);
    };
    var y = function (v) {
      return H - pad.b - (v - b.min) / (b.max - b.min) * (H - pad.t - pad.b);
    };
    this._xfn = x; this._yfn = y; this._boundsCache = b; this._size = c;

    // grid + y labels
    ctx.font = "11px " + cssVar("--font");
    var ticks = niceTicks(b.min, b.max, 5);
    ctx.strokeStyle = grid;
    ctx.fillStyle = muted;
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    ticks.forEach(function (v) {
      var yy = y(v);
      ctx.beginPath();
      ctx.moveTo(pad.l, yy);
      ctx.lineTo(W - pad.r, yy);
      ctx.stroke();
      ctx.fillText(this.valueFmt(v), pad.l - 8, yy + 3.5);
    }, this);

    // x labels
    var span = b.tmax - b.tmin;
    var nX = Math.max(2, Math.min(7, Math.floor(W / 110)));
    ctx.textAlign = "center";
    for (var i = 0; i <= nX; i++) {
      var t = b.tmin + span * i / nX;
      ctx.fillText(fmtTime(t, span), x(t), H - 8);
    }

    // series
    this.series.forEach(function (s) {
      var pts = s.points.filter(function (p) {
        return p.v !== null && parseTime(p.t) !== null;
      });
      if (!pts.length) return;

      if (this.area && pts.length > 1) {
        var grad = ctx.createLinearGradient(0, pad.t, 0, H - pad.b);
        grad.addColorStop(0, s.color + "44");
        grad.addColorStop(1, s.color + "00");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(x(parseTime(pts[0].t)), H - pad.b);
        pts.forEach(function (p) { ctx.lineTo(x(parseTime(p.t)), y(p.v)); });
        ctx.lineTo(x(parseTime(pts[pts.length - 1].t)), H - pad.b);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      pts.forEach(function (p, i) {
        var px = x(parseTime(p.t)), py = y(p.v);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }, this);
  };

  LineChart.prototype._bind = function () {
    var self = this;
    this.canvas.addEventListener("mousemove", this._move = function (ev) {
      var rect = self.canvas.getBoundingClientRect();
      var mx = ev.clientX - rect.left;
      var b = self._boundsCache, x = self._xfn, y = self._yfn;
      if (!b) return;
      var pad = self._pad();
      if (mx < pad.l - 10 || mx > self._size.w - pad.r + 10) return self._leave();

      var best = null, bestDist = Infinity;
      self.series.forEach(function (s) {
        s.points.forEach(function (p) {
          var t = parseTime(p.t);
          if (t === null) return;
          var d = Math.abs(x(t) - mx);
          if (d < bestDist) { bestDist = d; best = { s: s, p: p }; }
        });
      });
      if (!best || bestDist > 60) return self._leave();

      self._draw();
      var ctx = self.canvas.getContext("2d");
      var cx = x(parseTime(best.p.t)), cy = y(best.p.v);

      ctx.strokeStyle = cssVar("--border2") || "#2d3d58";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, pad.t);
      ctx.lineTo(cx, self._size.h - pad.b);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = best.s.color;
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = cssVar("--panel") || "#121826";
      ctx.lineWidth = 2;
      ctx.stroke();

      var tip = self._tip();
      var span = b.tmax - b.tmin;
      tip.innerHTML =
        "<b>" + escapeHtml(best.s.name) + "</b><br>" +
        fmtTime(parseTime(best.p.t), span) + " — <b>" +
        self.valueFmt(best.p.v) + "</b>";
      tip.style.display = "block";
      tip.style.left = cx + "px";
      tip.style.top = (cy + 12) + "px";
    });
    this.canvas.addEventListener("mouseleave", this._leave = function () {
      var tip = self._tip();
      tip.style.display = "none";
      self._draw();
    });
  };

  LineChart.prototype._tip = function () {
    var wrap = this.canvas.parentElement;
    var tip = wrap.querySelector(".chart-tooltip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "chart-tooltip";
      wrap.appendChild(tip);
    }
    return tip;
  };

  // ----------------------------------------------------------------- BarChart

  function BarChart(canvas, opts) {
    this.canvas = canvas;
    this.opts = opts || {};
    this.groups = opts.groups || [];   // [{label, values:[{name, v, color}]}]
    this.valueFmt = opts.valueFmt || fmtNum;
    this._draw();
    if (window.ResizeObserver) {
      var self = this;
      this.ro = new ResizeObserver(function () { self._draw(); });
      this.ro.observe(canvas.parentElement);
    }
  }

  BarChart.prototype.destroy = function () {
    if (this.ro) this.ro.disconnect();
  };

  BarChart.prototype._draw = function () {
    var cv = this.canvas;
    var c = setupCanvas(cv);
    var ctx = c.ctx, W = c.w, H = c.h;
    var pad = { l: 58, r: 14, t: 12, b: 40 };
    ctx.clearRect(0, 0, W, H);

    var grid = cssVar("--border") || "#233047";
    var muted = cssVar("--faint") || "#5c6b82";

    var groups = this.groups.filter(function (g) { return g.values.length; });
    if (!groups.length) {
      ctx.fillStyle = muted;
      ctx.font = "13px " + cssVar("--font");
      ctx.textAlign = "center";
      ctx.fillText("No data recorded yet", W / 2, H / 2);
      return;
    }

    var min = 0, max = -Infinity;
    groups.forEach(function (g) {
      g.values.forEach(function (v) {
        if (v.v > max) max = v.v;
        if (v.v < min) min = v.v;
      });
    });
    if (max === min) max = min + 1;

    var y = function (v) {
      return H - pad.b - (v - min) / (max - min) * (H - pad.t - pad.b);
    };

    ctx.font = "11px " + cssVar("--font");
    var ticks = niceTicks(min, max, 5);
    ctx.strokeStyle = grid; ctx.fillStyle = muted;
    ctx.lineWidth = 1; ctx.textAlign = "right";
    ticks.forEach(function (v) {
      var yy = y(v);
      ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(W - pad.r, yy); ctx.stroke();
      ctx.fillText(this.valueFmt(v), pad.l - 8, yy + 3.5);
    }, this);

    var gw = (W - pad.l - pad.r) / groups.length;
    var barGap = 4;
    groups.forEach(function (g, gi) {
      var n = g.values.length;
      var bw = Math.max(3, (gw * 0.7 - barGap * (n - 1)) / n);
      g.values.forEach(function (v, vi) {
        var bx = pad.l + gi * gw + gw * 0.15 + vi * (bw + barGap);
        var by = y(v.v);
        ctx.fillStyle = v.color || PALETTE[vi % PALETTE.length];
        var r = Math.min(4, bw / 2);
        roundRect(ctx, bx, by, bw, H - pad.b - by, r);
        ctx.fill();
      });
      ctx.fillStyle = muted;
      ctx.textAlign = "center";
      var label = String(g.label || "");
      if (label.length > 10) label = label.slice(0, 9) + "…";
      ctx.fillText(label, pad.l + gi * gw + gw / 2, H - 22);
    });

    if (this.opts.legend) {
      var lx = pad.l;
      ctx.textAlign = "left";
      var self = this;
      this.opts.legend.forEach(function (name, i) {
        ctx.fillStyle = PALETTE[i % PALETTE.length];
        roundRect(ctx, lx, H - 12, 9, 9, 2);
        ctx.fill();
        ctx.fillStyle = muted;
        ctx.fillText(name, lx + 13, H - 4);
        lx += 13 + ctx.measureText(name).width + 16;
      });
    }
  };

  function roundRect(ctx, x, y, w, h, r) {
    if (h < 0) { y += h; h = -h; }
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------------------------------------------------------------- Sparkline

  function sparkline(canvas, points, color) {
    if (!points || !points.length) { canvas.style.display = "none"; return; }
    var dpr = window.devicePixelRatio || 1;
    var w = parseInt(canvas.getAttribute("width") || 120, 10);
    var h = parseInt(canvas.getAttribute("height") || 28, 10);
    canvas.width = w * dpr; canvas.height = h * dpr;
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var vs = points.map(function (p) { return p.v; });
    var mn = Math.min.apply(null, vs), mx = Math.max.apply(null, vs);
    if (mx === mn) mx = mn + 1;
    ctx.strokeStyle = color || "#4cc2ff";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    points.forEach(function (p, i) {
      var x = 2 + i / (points.length - 1 || 1) * (w - 4);
      var y = h - 3 - (p.v - mn) / (mx - mn) * (h - 6);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  window.SteamCharts = {
    LineChart: LineChart,
    BarChart: BarChart,
    sparkline: sparkline,
    fmtNum: fmtNum,
    PALETTE: PALETTE,
    escapeHtml: escapeHtml,
  };
})();
