/* SteamIO — API client + shared formatting helpers */

var API = {
  async get(path) {
    var r = await fetch(path, { headers: { Accept: "application/json" } });
    var data = await r.json().catch(function () { return { error: "Bad response" }; });
    if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
    return data;
  },
  async post(path, body) {
    var r = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    var data = await r.json().catch(function () { return { error: "Bad response" }; });
    if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
    return data;
  },
  async del(path) {
    var r = await fetch(path, { method: "DELETE" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  },
};

var CURRENCY_SYMBOLS = {
  EUR: "€", USD: "$", GBP: "£", PLN: "zł", HUF: "Ft", RON: "lei",
  RUB: "₽", TRY: "₺", BRL: "R$", JPY: "¥", KRW: "₩", CNY: "¥",
  TWD: "NT$", HKD: "HK$", SGD: "S$", INR: "₹", CAD: "C$", AUD: "A$",
  NZD: "NZ$", CHF: "CHF ", SEK: "kr", NOK: "kr", DKK: "kr",
  ARS: "AR$", MXN: "MX$", CLP: "CLP$", COP: "COL$", PEN: "S/",
  ZAR: "R", AED: "AED ", SAR: "SAR ", ILS: "₪", THB: "฿",
  PHP: "₱", IDR: "Rp", MYR: "RM", VND: "₫", KZT: "₸", PKR: "Rs",
  UAH: "₴", QAR: "QR",
};

function fmtPrice(cents, currency) {
  if (cents === null || cents === undefined) return "–";
  var sym = CURRENCY_SYMBOLS[currency] || currency + " ";
  var v = cents / 100;
  var noDec = ["JPY", "KRW", "VND", "IDR", "CLP", "COP", "TWD", "HUF"];
  var s;
  if (noDec.indexOf(currency) >= 0) s = Math.round(v).toLocaleString("en-US");
  else s = v.toFixed(2);
  return sym + s;
}

function fmtNum(n) {
  if (n === null || n === undefined || isNaN(n)) return "–";
  return SteamCharts.fmtNum(n);
}

function timeAgo(ts) {
  if (!ts) return "–";
  var s = Math.floor(Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 30 * 86400) return Math.floor(s / 86400) + "d ago";
  return new Date(ts * 1000).toLocaleDateString();
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

function state() {
  return window.AppState || {};
}

function currentCurrency() {
  return (window.AppState && AppState.currency) || "EUR";
}
