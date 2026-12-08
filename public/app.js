// PegGap front end: premium board, asset drawer, size quotes, wallet view.

const $ = (s) => document.querySelector(s);
const state = {
  board: null,
  filter: "all",
  search: "",
  sort: { key: "volume24hUsd", asc: false },
  wallet: null,
  /** Wallet extension that can sign; null when an address was pasted (read only). */
  provider: null,
  /** Last quote shown, used to fill the swap confirmation. */
  lastQuote: null,
  swap: { enabled: false, maxUsd: 0 },
  openId: null,
  side: "buy",
  size: 10000,
  /** Premium alerts by asset id: { symbol, threshold, fired }. Kept in this browser. */
  alerts: loadAlerts(),
};

function loadAlerts() {
  try {
    return JSON.parse(localStorage.getItem("peggap.alerts") || "{}");
  } catch {
    return {};
  }
}
const saveAlerts = () => localStorage.setItem("peggap.alerts", JSON.stringify(state.alerts));

// ---------- formatting ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const price = (n) =>
  n == null ? "–" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 10 ? 4 : 2 })}`;
const usdShort = (n) => {
  if (n == null) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
};
const pct = (n, d = 2) => (n == null ? "–" : `${n > 0 ? "+" : ""}${n.toFixed(d)}%`);
const premClass = (n) => (n == null ? "na" : Math.abs(n) < 0.05 ? "flat" : n > 0 ? "pos" : "neg");
const SESSION = { open: "US market open", pre: "Pre-market", post: "After hours", closed: "US market closed", unknown: "Session unknown" };
const REF_KIND = { live: "live", extended: "extended hrs", "last-close": "last close" };
const RISK = { ok: "Low", watch: "Watch", high: "High" };
const ago = (ms) => {
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
};

async function api(path) {
  const res = await fetch(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

// ---------- board ----------
async function loadBoard() {
  try {
    state.board = await api("/api/board");
    state.swap = state.board.swap ?? state.swap;
    renderCards();
    renderRows();
    checkAlerts();
    const s = state.board.session;
    const pill = $("#session");
    pill.textContent = SESSION[s] || s;
    pill.className = `pill ${s}`;
    $("#updated").textContent = `Updated ${new Date(state.board.updatedAt).toLocaleTimeString()} · refreshes every 60s · ${state.board.rows.length} tokenized stocks with Solana liquidity, ranked by 24h volume.`;
  } catch (e) {
    if (!state.board) $("#rows").innerHTML = `<tr><td colspan="7" class="empty err">${esc(e.message)}</td></tr>`;
  }
}

function renderCards() {
  const { summary: s, session } = state.board;
  const cards = [
    ["Tracked on Solana", s.tracked, `${s.withReference} with a share price to compare`],
    ["Typical gap", s.medianAbsPremiumPct == null ? "–" : `${s.medianAbsPremiumPct.toFixed(2)}%`, `median of ${s.deepCount} deep-liquidity tokens${session === "open" ? "" : ", vs last close"}`],
    ["Wide gaps now", s.wideCount, `≥1% while the market is open`],
    ["High risk", s.highRiskCount, "thin pools or price mismatch"],
    ["Solana liquidity", usdShort(s.totalReserveUsd), "total pool reserves tracked"],
  ];
  $("#cards").innerHTML = cards
    .map(([l, v, sub]) => `<div class="card"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(sub)}</div></div>`)
    .join("");
}

function visibleRows() {
  const q = state.search.trim().toLowerCase();
  let rows = state.board.rows.filter((r) => {
    if (q && !`${r.symbol} ${r.name} ${r.ticker ?? ""}`.toLowerCase().includes(q)) return false;
    if (state.filter === "tradable") return (r.reserveUsd ?? 0) >= 500000 && r.premiumPct != null;
    if (state.filter === "wide") return r.premiumPct != null && Math.abs(r.premiumPct) >= 1;
    if (state.filter === "risk") return r.risk === "high";
    return true;
  });
  const { key, asc } = state.sort;
  const riskRank = { ok: 0, watch: 1, high: 2 };
  const val = (r) =>
    key === "name" ? r.symbol : key === "risk" ? riskRank[r.risk] : key === "premiumPct" ? (r.premiumPct == null ? null : Math.abs(r.premiumPct)) : r[key];
  rows = [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "string" ? x.localeCompare(y) : x - y;
    return asc ? c : -c;
  });
  return rows;
}

function renderRows() {
  const rows = visibleRows();
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.sort === state.sort.key);
    th.classList.toggle("asc", th.dataset.sort === state.sort.key && state.sort.asc);
  });
  if (!rows.length) {
    $("#rows").innerHTML = `<tr><td colspan="7" class="empty">No assets match.</td></tr>`;
    return;
  }
  $("#rows").innerHTML = rows
    .map((r) => {
      const p = r.premiumPct;
      const w = p == null ? 0 : Math.min(40, Math.abs(p) * 20);
      const color = p == null ? "transparent" : p > 0 ? "var(--green)" : "var(--red)";
      const topFlag = r.flags.find((f) => f.level !== "info") ?? r.flags[0];
      return `<tr tabindex="0" data-id="${esc(r.id)}">
        <td><div class="asset">${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<img alt="">`}<div><div class="sym">${esc(r.symbol)}${state.alerts[r.id] ? `<span class="alert-chip${state.alerts[r.id].fired ? " hit" : ""}" title="Premium alert">alert ≥${state.alerts[r.id].threshold}%</span>` : ""}</div><div class="nm">${esc(r.name)}</div></div></div></td>
        <td class="num">${price(r.tokenPrice)}${r.priceSource === "coingecko" ? `<span class="ref-kind">aggregated</span>` : ""}</td>
        <td class="num">${r.referencePrice == null ? "–" : price(r.referencePrice)}${r.ticker ? `<span class="ref-kind">${esc(r.ticker)}${r.referenceKind ? ` · ${REF_KIND[r.referenceKind]}` : ""}</span>` : ""}</td>
        <td class="num"><span class="bar" style="width:${w}px;background:${color}"></span><span class="prem ${premClass(p)}">${p == null ? "n/a" : pct(p)}</span></td>
        <td class="num">${usdShort(r.reserveUsd)}</td>
        <td class="num">${usdShort(r.volume24hUsd)}</td>
        <td><span class="risk ${r.risk}">${RISK[r.risk]}</span>${topFlag ? `<span class="flag-chip">${esc(topFlag.label)}</span>` : ""}</td>
      </tr>`;
    })
    .join("");
}

$("#rows").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-id]");
  if (tr) openAsset(tr.dataset.id);
});
$("#rows").addEventListener("keydown", (e) => {
  const tr = e.target.closest("tr[data-id]");
  if (tr && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    openAsset(tr.dataset.id);
  }
});
document.querySelectorAll("th[data-sort]").forEach((th) =>
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    state.sort = state.sort.key === key ? { key, asc: !state.sort.asc } : { key, asc: key === "name" };
    renderRows();
  }),
);
document.querySelectorAll(".chip").forEach((c) =>
  c.addEventListener("click", () => {
    document.querySelectorAll(".chip").forEach((x) => x.classList.toggle("active", x === c));
    state.filter = c.dataset.filter;
    renderRows();
  }),
);
$("#search").addEventListener("input", (e) => {
  state.search = e.target.value;
  if (state.board) renderRows();
});

// ---------- detail drawer ----------
async function openAsset(id) {
  state.openId = id;
  $("#drawer").classList.remove("hidden");
  $("#scrim").classList.remove("hidden");
  const row = state.board?.rows.find((r) => r.id === id);
  if (row) {
    renderDetail({ ...row, loading: true });
    runQuote(row);
  } else {
    $("#detail").innerHTML = `<p class="skeleton">Loading…</p>`;
  }
  try {
    const d = await api(`/api/asset/${encodeURIComponent(id)}`);
    if (state.openId !== id) return;
    if (row) updateDetail(d);
    else {
      renderDetail(d);
      runQuote(d);
    }
  } catch (e) {
    if (state.openId !== id) return;
    const msg = `<p class="err">${esc(e.message)}</p>`;
    if ($("#d-chart")) {
      $("#d-chart").innerHTML = msg;
      $("#d-pools").innerHTML = "";
    } else $("#detail").innerHTML = msg;
  }
}

function closeDrawer() {
  state.openId = null;
  $("#drawer").classList.add("hidden");
  $("#scrim").classList.add("hidden");
}
$("#close").addEventListener("click", closeDrawer);
$("#scrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => e.key === "Escape" && closeDrawer());

// The drawer opens at once from the board row (stats, flags, quote), then
// pools and history fill in when /api/asset answers.
function topHtml(d) {
  const solscan = `https://solscan.io/token/${encodeURIComponent(d.mint)}`;
  return `
    <div class="d-head">
      ${d.image ? `<img src="${esc(d.image)}" alt="">` : ""}
      <div>
        <h2>${esc(d.symbol)} <span class="risk ${d.risk}">${RISK[d.risk]} risk</span></h2>
        <div class="fine">${esc(d.name)} · tracks ${d.ticker ? esc(d.ticker) : "no listed share"} · <a href="${solscan}" target="_blank" rel="noopener">mint ${esc(d.mint.slice(0, 4))}…${esc(d.mint.slice(-4))}</a></div>
      </div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Solana price</div><div class="value">${price(d.tokenPrice)}</div></div>
      <div class="stat"><div class="label">Share price${d.referenceKind ? ` (${REF_KIND[d.referenceKind]})` : ""}</div><div class="value">${price(d.referencePrice)}</div></div>
      <div class="stat"><div class="label">Premium</div><div class="value prem ${premClass(d.premiumPct)}">${d.premiumPct == null ? "n/a" : pct(d.premiumPct)}</div></div>
      <div class="stat"><div class="label">Solana liquidity</div><div class="value">${usdShort(d.reserveUsd)}</div></div>
      <div class="stat"><div class="label">24h volume</div><div class="value">${usdShort(d.volume24hUsd)}</div></div>
      <div class="stat"><div class="label">Pool spread</div><div class="value">${d.loading ? "…" : d.poolSpreadPct == null ? "–" : `${d.poolSpreadPct.toFixed(2)}%`}</div></div>
    </div>
    <p class="fine attrib">Solana price, liquidity and volume: ${CG_LINK("Data provided by CoinGecko")}. Share price: Yahoo Finance or Finnhub.</p>
    ${d.flags.length ? `<div class="section"><h3>What to know</h3><div class="flags">${d.flags.map((f) => `<div class="flag ${f.level}"><b>${esc(f.label)}</b><p>${esc(f.detail)}</p></div>`).join("")}</div></div>` : `<div class="section"><div class="flag info"><b>No warnings</b><p>Deep pools, a fresh share price and a small gap.</p></div></div>`}`;
}

const CG_URL = "https://www.coingecko.com/en/api?utm_source=peggap&utm_medium=referral";
const CG_LINK = (text) => `<a href="${CG_URL}" target="_blank" rel="noopener">${text}</a>`;

function chartHtml(d) {
  if (d.loading) return `<h3>Last 7 days: Solana token vs share</h3><p class="skeleton">Loading 7-day history…</p>`;
  const hs = d.historySummary;
  return `
      <h3>Last 7 days: Solana token vs share</h3>
      ${chartSvg(d)}
      <div class="legend"><span><i style="background:var(--purple)"></i>${esc(d.symbol)} ${d.historySource === "solana-pool" ? `on Solana (24/7, ${esc(d.historyPool?.name ?? "")} · ${esc(d.historyPool?.dex ?? "")})` : "(CoinGecko aggregated price, 24/7)"}</span><span><i style="background:var(--green)"></i>${esc(d.ticker ?? "share")} (market hours)</span></div>
      <p class="fine attrib">Token history: ${CG_LINK("Powered by CoinGecko API")} (${d.historySource === "solana-pool" ? "Solana pool hourly OHLCV" : "hourly market chart"}). Share history: Yahoo Finance.</p>
      ${d.historyError && d.tokenSeries?.length ? `<p class="fine">${esc(d.historyError)}</p>` : ""}
      ${hs ? `<p class="fine">Over ${hs.points} market-hour samples: average gap ${pct(hs.meanPct)}, typical size ${hs.meanAbsPct.toFixed(2)}%, range ${pct(hs.minPct)} to ${pct(hs.maxPct)}.</p>` : `<p class="fine">No overlapping share price history to compare.</p>`}`;
}

function poolsHtml(d) {
  if (d.loading) return `<h3>Solana pools</h3><p class="skeleton">Loading Solana pools…</p>`;
  return `
      <h3>Solana pools</h3>
      ${d.pools.length ? `<div class="table-wrap"><table class="pools"><thead><tr><th>Pool</th><th>DEX</th><th class="num">Price</th><th class="num">Liquidity</th><th class="num">24h vol</th></tr></thead><tbody>
        ${d.pools.map((p) => `<tr><td><a href="https://www.geckoterminal.com/solana/pools/${encodeURIComponent(p.address)}" target="_blank" rel="noopener">${esc(p.name)}</a></td><td>${esc(p.dex)}</td><td class="num">${price(p.priceUsd)}</td><td class="num">${usdShort(p.reserveUsd)}</td><td class="num">${usdShort(p.volume24hUsd)}</td></tr>`).join("")}
      </tbody></table></div>
      <p class="fine attrib">${CG_LINK("On-chain data powered by CoinGecko API")}. Pool links open GeckoTerminal.</p>` : `<p class="fine">No pools found.</p>`}`;
}

/** Fill in pools, history and pool-based flags once the detail arrives. */
function updateDetail(d) {
  $("#d-top").innerHTML = topHtml(d);
  $("#d-chart").innerHTML = chartHtml(d);
  $("#d-pools").innerHTML = poolsHtml(d);
}

function renderDetail(d) {
  $("#detail").innerHTML = `
    <div id="d-top">${topHtml(d)}</div>
    <div class="section" id="d-alert"></div>
    <div class="section">
      <h3>Price at your trade size</h3>
      <div class="size">
        <div class="size-row">
          <div class="seg" role="group" aria-label="Side">
            <button data-side="buy" class="${state.side === "buy" ? "active" : ""}">Buy</button>
            <button data-side="sell" class="${state.side === "sell" ? "active" : ""}">Sell</button>
          </div>
          <label class="fine" for="size-input">USD</label>
          <input id="size-input" type="number" min="10" max="5000000" step="100" value="${state.size}">
          ${[1000, 10000, 50000, 250000].map((v) => `<button class="btn small ghost" data-size="${v}">${usdShort(v)}</button>`).join("")}
        </div>
        <div id="quote-out" class="quote-out"></div>
        <p id="quote-note" class="fine quote-note"></p>
        <div id="swap-area" class="swap-area"></div>
      </div>
    </div>
    <div class="section" id="d-chart">${chartHtml(d)}</div>
    <div class="section" id="d-pools">${poolsHtml(d)}</div>`;

  document.querySelectorAll(".seg button").forEach((b) =>
    b.addEventListener("click", () => {
      state.side = b.dataset.side;
      document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("active", x === b));
      runQuote(d);
    }),
  );
  document.querySelectorAll("[data-size]").forEach((b) =>
    b.addEventListener("click", () => {
      state.size = Number(b.dataset.size);
      $("#size-input").value = state.size;
      runQuote(d);
    }),
  );
  renderAlertBox(d);
  let t;
  $("#size-input").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => {
      const v = Number(e.target.value);
      if (v >= 10) {
        state.size = v;
        runQuote(d);
      }
    }, 500);
  });
}

let quoteSeq = 0;
async function runQuote(d) {
  const seq = ++quoteSeq;
  const out = $("#quote-out");
  if (!out) return;
  out.innerHTML = `<p class="skeleton">Asking Jupiter for the best route…</p>`;
  $("#quote-note").textContent = "";
  state.lastQuote = null;
  renderSwapArea();
  try {
    const q = await api(`/api/quote/${encodeURIComponent(d.id)}?side=${state.side}&usd=${state.size}`);
    if (seq !== quoteSeq || !$("#quote-out")) return;
    state.lastQuote = q;
    renderSwapArea();
    const verb = q.side === "buy" ? "pay" : "receive";
    out.innerHTML = `
      <div class="stat"><div class="label">Fill price</div><div class="value">${price(q.effectivePrice)}</div></div>
      <div class="stat"><div class="label">Premium you ${verb}</div><div class="value prem ${userClass(q)}">${q.effectivePremiumPct == null ? "n/a" : pct(q.effectivePremiumPct)}</div></div>
      <div class="stat" title="Fill price compared with the Solana price above"><div class="label">Cost of size</div><div class="value">${q.sizeCostPct.toFixed(2)}%</div></div>`;
    const sizeNote =
      q.sizeCostPct < 0
        ? ` Cost of size is negative: this route fills better than the Solana price above, which is CoinGecko's price across all pools and can trail the best pool by a moment.`
        : "";
    const gapUsd = q.effectivePremiumPct == null ? null : (q.usdSize * q.effectivePremiumPct) / 100;
    $("#quote-note").textContent =
      `${q.side === "buy" ? "Buying" : "Selling"} ${q.tokenAmount.toFixed(4)} ${q.symbol} for ${price(q.usdSize)} via ${q.route.join(" → ") || "Jupiter"}.` +
      (gapUsd == null
        ? ""
        : q.referenceKind === "last-close"
          ? ` That is ${usdShort(Math.abs(gapUsd))} ${gapUsd > 0 ? "above" : "below"} the stock's last close, but the market is shut: the gap mostly reflects where traders expect the next open, not a saving or a cost you could lock in.`
          : ` Compared with the share price${q.referenceKind === "extended" ? " (extended hours)" : ""}, that is ${usdShort(Math.abs(gapUsd))} ${(q.side === "buy") === gapUsd > 0 ? "worse" : "better"} than ${q.side === "buy" ? "buying" : "selling"} the stock itself.`) +
      ` Price impact ${q.priceImpactPct.toFixed(2)}%.` +
      sizeNote;
  } catch (e) {
    if (seq === quoteSeq && $("#quote-out")) out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

// Colour a fill by whether it is good for the user: paying a premium (buy) or
// selling at a discount is red, the opposite green.
function userClass(q) {
  const p = q.effectivePremiumPct;
  if (p == null) return "na";
  if (Math.abs(p) < 0.05) return "flat";
  return (q.side === "buy") === p > 0 ? "neg" : "pos";
}

// Two-line chart: token (24/7) and share (market hours), shared price axis.
function chartSvg(d) {
  const token = d.tokenSeries ?? [];
  const stock = (d.history ?? []).map((h) => ({ time: h.time, price: h.stock }));
  if (token.length < 2) return `<p class="fine">${esc(d.historyError ?? "Not enough Solana trading history to chart.")}</p>`;
  const W = 640, H = 230, L = 52, R = 10, T = 12, B = 26;
  const all = [...token, ...stock];
  const t0 = Math.min(...all.map((p) => p.time)), t1 = Math.max(...all.map((p) => p.time));
  let lo = Math.min(...all.map((p) => p.price)), hi = Math.max(...all.map((p) => p.price));
  const pad = (hi - lo) * 0.08 || hi * 0.01;
  lo -= pad; hi += pad;
  const x = (t) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const y = (p) => T + (1 - (p - lo) / (hi - lo)) * (H - T - B);
  const path = (pts, gapSec) => {
    let s = "";
    pts.forEach((p, i) => {
      const jump = i === 0 || p.time - pts[i - 1].time > gapSec;
      s += `${jump ? "M" : "L"}${x(p.time).toFixed(1)},${y(p.price).toFixed(1)}`;
    });
    return s;
  };
  const ticks = [0, 0.5, 1].map((f) => lo + f * (hi - lo));
  const days = [];
  for (let t = Math.ceil(t0 / 86400) * 86400; t <= t1; t += 86400) days.push(t);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Token and share price over 7 days">
    ${ticks.map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="#22304d"/><text x="${L - 6}" y="${y(p) + 4}" text-anchor="end">${p.toFixed(p < 10 ? 2 : 0)}</text>`).join("")}
    ${days.map((t) => `<text x="${x(t)}" y="${H - 8}" text-anchor="middle">${new Date(t * 1000).toLocaleDateString("en-US", { weekday: "short" })}</text>`).join("")}
    <path d="${path(token, 3 * 3600)}" fill="none" stroke="#9945ff" stroke-width="1.8"/>
    <path d="${path(stock, 2 * 3600)}" fill="none" stroke="#14f195" stroke-width="2"/>
    ${stock.map((p) => `<circle cx="${x(p.time).toFixed(1)}" cy="${y(p.price).toFixed(1)}" r="1.8" fill="#14f195"/>`).join("")}
  </svg>`;
}

// ---------- swap ----------
// PegGap builds an unsigned Jupiter transaction; the user's wallet shows it,
// signs it and sends it. The server never sees a key and never holds funds.

function renderSwapArea(status) {
  const el = $("#swap-area");
  if (!el) return;
  if (!state.swap.enabled) {
    el.innerHTML = "";
    return;
  }
  const q = state.lastQuote;
  if (!state.provider) {
    el.innerHTML = `<p class="fine">Connect a Solana wallet (Phantom, Solflare or Backpack) to trade this route yourself, up to ${price(state.swap.maxUsd)}.</p>`;
    return;
  }
  const over = state.size > state.swap.maxUsd;
  el.innerHTML = `
    <div class="swap-row">
      <button id="swap-btn" class="btn primary" ${!q || over ? "disabled" : ""}>
        ${q ? `${q.side === "buy" ? "Buy" : "Sell"} ${price(q.usdSize)} of ${esc(q.symbol)} with wallet` : "Swap with wallet"}
      </button>
      <span class="fine">${over ? `Swaps are capped at ${price(state.swap.maxUsd)} on this demo. Lower the size to trade.` : "Real mainnet trade. You review and sign it in your wallet."}</span>
    </div>
    ${status ? `<p class="swap-status ${status.kind}">${status.html}</p>` : ""}`;
  $("#swap-btn")?.addEventListener("click", openSwapDialog);
}

function openSwapDialog() {
  const q = state.lastQuote;
  if (!q || !state.provider) return;
  const buy = q.side === "buy";
  const prem = q.effectivePremiumPct;
  $("#swap-summary").innerHTML = `
    <dl class="swap-dl">
      <dt>${buy ? "You pay" : "You sell"}</dt><dd>${buy ? `${price(q.usdSize)} USDC` : `${q.tokenAmount.toFixed(4)} ${esc(q.symbol)}`}</dd>
      <dt>${buy ? "You receive" : "You receive"}</dt><dd>${buy ? `≈ ${q.tokenAmount.toFixed(4)} ${esc(q.symbol)}` : `≈ ${price(q.usdSize)} USDC`}</dd>
      <dt>Minimum after 0.5% slippage</dt><dd>${buy ? `${q.minimumReceived.toFixed(4)} ${esc(q.symbol)}` : `${price(q.minimumReceived)} USDC`}</dd>
      <dt>Fill price</dt><dd>${price(q.effectivePrice)}</dd>
      <dt>Vs the share price</dt><dd class="prem ${userClass(q)}">${prem == null ? "n/a" : pct(prem)}${q.referenceKind === "last-close" ? " (vs last close)" : ""}</dd>
      <dt>Route</dt><dd>${esc(q.route.join(" → ") || "Jupiter")}</dd>
      <dt>Wallet</dt><dd class="mono">${esc(state.wallet.slice(0, 4))}…${esc(state.wallet.slice(-4))}</dd>
    </dl>
    <p class="fine">The quote is refreshed and re-checked against your balances when you confirm. Network fee: a fraction of a cent in SOL (plus about 0.002 SOL rent the first time you hold this token).</p>`;
  $("#swap-error").textContent = "";
  $("#swap-confirm").disabled = false;
  $("#swap-confirm").textContent = "Confirm in wallet";
  $("#swap-dialog").showModal();
}

let web3;
async function loadWeb3() {
  // Loaded only when someone trades, so the page stays light.
  web3 ??= await import("https://esm.sh/@solana/web3.js@1.98.0");
  return web3;
}

function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function confirmSwap() {
  const q = state.lastQuote;
  const provider = state.provider;
  if (!q || !provider) return;
  const btn = $("#swap-confirm");
  btn.disabled = true;
  $("#swap-error").textContent = "";
  try {
    btn.textContent = "Preparing transaction…";
    const [{ VersionedTransaction }, built] = await Promise.all([
      loadWeb3(),
      fetch(`/api/swap/${encodeURIComponent(q.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ side: q.side, usd: state.size, wallet: state.wallet }),
      }).then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
        return body;
      }),
    ]);
    const tx = VersionedTransaction.deserialize(base64ToBytes(built.transaction));
    btn.textContent = "Approve in your wallet…";
    let signature;
    if (typeof provider.signAndSendTransaction === "function") {
      const res = await provider.signAndSendTransaction(tx);
      signature = typeof res === "string" ? res : res?.signature;
    } else {
      throw new Error("This wallet can't sign and send transactions from a web page.");
    }
    if (!signature) throw new Error("The wallet did not return a transaction signature.");
    $("#swap-dialog").close();
    trackTx(signature, built);
  } catch (e) {
    const msg = e?.message ?? String(e);
    $("#swap-error").textContent = /reject|denied|cancel/i.test(msg) ? "You cancelled the transaction in your wallet." : msg;
    btn.disabled = false;
    btn.textContent = "Try again";
  }
}

async function trackTx(signature, built) {
  // Only show the status while that asset is still open.
  const show = (status) => {
    if (state.openId === built.id) renderSwapArea(status);
  };
  const link = `<a href="https://solscan.io/tx/${encodeURIComponent(signature)}" target="_blank" rel="noopener">view on Solscan</a>`;
  const what = `${built.side === "buy" ? "Buy" : "Sell"} ${price(built.usdSize)} of ${esc(built.symbol)}`;
  show({ kind: "pending", html: `${what}: submitted, waiting for confirmation… (${link})` });
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const st = await api(`/api/tx/${encodeURIComponent(signature)}`);
      if (st.state === "confirmed" || st.state === "finalized") {
        show({ kind: "ok", html: `${what}: confirmed on Solana (${link}).` });
        if (state.wallet) loadWallet(state.wallet);
        return;
      }
      if (st.state === "failed") {
        show({ kind: "err", html: `${what}: failed on chain, nothing was swapped (${link}). The price may have moved past the 0.5% slippage limit.` });
        return;
      }
    } catch {
      // Keep polling through brief RPC errors.
    }
  }
  show({ kind: "pending", html: `${what}: still not confirmed after 90 seconds. Check its status (${link}).` });
}

$("#swap-confirm").addEventListener("click", (e) => {
  e.preventDefault();
  confirmSwap();
});
$("#swap-cancel").addEventListener("click", () => $("#swap-dialog").close());

// ---------- wallet ----------
function walletProvider() {
  const w = window;
  return w.phantom?.solana ?? w.solflare ?? w.backpack?.solana ?? (w.solana?.connect ? w.solana : null);
}

$("#connect").addEventListener("click", async () => {
  const p = walletProvider();
  if (!p) {
    $("#addr-input").value = "";
    $("#addr-dialog").showModal();
    return;
  }
  try {
    const res = await p.connect();
    const key = (res?.publicKey ?? p.publicKey)?.toString();
    if (key) {
      state.provider = p;
      loadWallet(key);
      renderSwapArea();
      if (state.swap.enabled) loadWeb3().catch(() => {}); // warm up for a faster first swap
    }
  } catch (e) {
    alert(`Wallet connection cancelled: ${e.message ?? e}`);
  }
});
$("#addr-form").addEventListener("submit", (e) => {
  const v = $("#addr-input").value.trim();
  if (e.submitter?.value === "ok" && v) {
    state.provider = null; // a pasted address can be viewed, not traded
    loadWallet(v);
    renderSwapArea();
  }
});
$("#disconnect").addEventListener("click", () => {
  walletProvider()?.disconnect?.().catch?.(() => {});
  state.wallet = null;
  state.provider = null;
  renderSwapArea();
  $("#wallet").classList.add("hidden");
  $("#connect").textContent = "Connect wallet";
});

async function loadWallet(address) {
  state.wallet = address;
  $("#wallet").classList.remove("hidden");
  $("#wallet-addr").textContent = `${address.slice(0, 4)}…${address.slice(-4)}`;
  $("#connect").textContent = `${address.slice(0, 4)}…${address.slice(-4)}`;
  $("#wallet-body").innerHTML = `<p class="skeleton">Reading token accounts from Solana…</p>`;
  try {
    const w = await api(`/api/wallet/${encodeURIComponent(address)}`);
    if (state.wallet !== address) return;
    if (!w.holdings.length) {
      $("#wallet-body").innerHTML = `<p class="fine">No tokenized stocks in this wallet. Pick one on the board below to see what buying would cost.</p>`;
      return;
    }
    const gap = w.totalGapUsd;
    $("#wallet-body").innerHTML = `
      <div class="wallet-sum">
        <div class="card"><div class="label">Value at Solana prices</div><div class="value">${price(w.totalValue)}</div></div>
        <div class="card"><div class="label">Value at share prices</div><div class="value">${price(w.totalFairValue)}</div><div class="sub">for holdings with a share price</div></div>
        <div class="card"><div class="label">${gap >= 0 ? "Premium you hold" : "Discount you hold"}</div><div class="value prem ${premClass(gap)}">${gap >= 0 ? "+" : "−"}${price(Math.abs(gap))}</div><div class="sub">token value minus share value</div></div>
      </div>
      <div class="table-wrap"><table class="board"><thead><tr><th>Asset</th><th class="num">Amount</th><th class="num">Value</th><th class="num">At share price</th><th class="num">Premium</th><th>Risk</th></tr></thead><tbody>
        ${w.holdings.map((h) => `<tr data-id="${esc(h.id)}" tabindex="0"><td><div class="asset">${h.image ? `<img src="${esc(h.image)}" alt="">` : ""}<div><div class="sym">${esc(h.symbol)}</div><div class="nm">${esc(h.name)}</div></div></div></td><td class="num">${h.amount.toFixed(4)}</td><td class="num">${price(h.value)}</td><td class="num">${price(h.fairValue)}</td><td class="num"><span class="prem ${premClass(h.premiumPct)}">${h.premiumPct == null ? "n/a" : pct(h.premiumPct)}</span></td><td><span class="risk ${h.risk}">${RISK[h.risk]}</span></td></tr>`).join("")}
      </tbody></table></div>`;
    $("#wallet-body").querySelectorAll("tr[data-id]").forEach((tr) => {
      if (state.board?.rows.some((r) => r.id === tr.dataset.id)) tr.addEventListener("click", () => openAsset(tr.dataset.id));
      else tr.style.cursor = "default";
    });
  } catch (e) {
    $("#wallet-body").innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

// ---------- start ----------
loadBoard();
setInterval(loadBoard, 60_000);
setInterval(() => {
  if (state.board) $("#updated").textContent = $("#updated").textContent.replace(/^Updated [^·]+/, `Updated ${ago(state.board.updatedAt)} `);
}, 15_000);

// ---------- premium alerts ----------
// Kept in this browser (localStorage) and checked on every board refresh while
// the page is open. Each alert fires once when the gap reaches the level, and
// re-arms after the gap falls back below 80% of it.
function renderAlertBox(d) {
  const box = $("#d-alert");
  if (!box) return;
  const a = state.alerts[d.id];
  box.innerHTML = `
    <h3>Premium alert</h3>
    <div class="size-row">
      <label class="fine" for="alert-input">Notify me when the premium or discount reaches</label>
      <input id="alert-input" type="number" min="0.1" max="50" step="0.1" value="${a?.threshold ?? 1}">
      <span class="fine">%</span>
      <button class="btn small primary" id="alert-set">${a ? "Update" : "Set alert"}</button>
      ${a ? `<button class="btn small ghost" id="alert-remove">Remove</button>` : ""}
    </div>
    <p class="fine">${
      a
        ? `Watching ${esc(d.symbol)} at ±${a.threshold}%. ${a.fired ? "It is past that level now." : "It has not reached it yet."} Checked every 60 seconds while PegGap is open in this browser.`
        : "PegGap checks every 60 seconds while this page is open and notifies you once each time the gap crosses your level."
    }</p>`;
  $("#alert-set").addEventListener("click", async () => {
    const v = Number($("#alert-input").value);
    if (!(v >= 0.1 && v <= 50)) return toast("Pick a level between 0.1% and 50%.");
    state.alerts[d.id] = { symbol: d.symbol, threshold: Math.round(v * 10) / 10, fired: false };
    saveAlerts();
    if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission().catch(() => {});
    toast(`Alert set: ${d.symbol} at ±${state.alerts[d.id].threshold}%.`);
    checkAlerts();
    renderAlertBox(d);
    if (state.board) renderRows();
  });
  $("#alert-remove")?.addEventListener("click", () => {
    delete state.alerts[d.id];
    saveAlerts();
    renderAlertBox(d);
    if (state.board) renderRows();
  });
}

function checkAlerts() {
  if (!state.board) return;
  let changed = false;
  for (const [id, a] of Object.entries(state.alerts)) {
    const r = state.board.rows.find((x) => x.id === id);
    if (!r || r.premiumPct == null) continue;
    const gap = Math.abs(r.premiumPct);
    if (!a.fired && gap >= a.threshold) {
      a.fired = true;
      changed = true;
      const vs = r.referenceKind === "last-close" ? "the last close (market shut)" : r.referenceKind === "extended" ? "the extended-hours price" : "the live share price";
      notify(
        `${r.symbol} ${r.premiumPct > 0 ? "premium" : "discount"} ${pct(r.premiumPct)}`,
        `${r.symbol} on Solana is ${pct(r.premiumPct)} vs ${vs}. Liquidity ${usdShort(r.reserveUsd)}, ${RISK[r.risk].toLowerCase()} risk.`,
        id,
      );
    } else if (a.fired && gap < a.threshold * 0.8) {
      a.fired = false;
      changed = true;
    }
  }
  if (changed) {
    saveAlerts();
    renderRows();
    const open = state.openId && state.board.rows.find((r) => r.id === state.openId);
    if (open) renderAlertBox(open);
  }
}

function notify(title, body, id) {
  toast(`<b>${esc(title)}</b><br>${esc(body)}`, id);
  if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
    try {
      const n = new Notification(`PegGap: ${title}`, { body });
      n.onclick = () => {
        window.focus();
        openAsset(id);
      };
    } catch {
      /* some browsers only allow notifications from a service worker */
    }
  }
}

function toast(html, id) {
  let box = $("#toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = html;
  if (id) {
    el.classList.add("link");
    el.addEventListener("click", () => openAsset(id));
  }
  box.append(el);
  setTimeout(() => el.remove(), 9000);
}
