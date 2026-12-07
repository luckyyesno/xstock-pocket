'use strict';

// xStock Pocket UI: polls /api/assets, renders plain-language gap cards,
// threshold alerts and a localStorage watchlist. Green = cheaper on-chain,
// red = pricier on-chain. Nothing else uses those colours.

const LS_KEY = 'pocket-watchlist-v1';

const ui = {
  payload: null,
  tab: 'home',
  threshold: 1,
  watch: new Set(JSON.parse(localStorage.getItem(LS_KEY) || '[]')),
  detailId: null,
};

const fmtUsd = (n, digits = 2) =>
  n == null ? 'n/a' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const fmtBig = (n) =>
  n == null ? 'n/a' : n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB') : '—');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function saveWatch() {
  localStorage.setItem(LS_KEY, JSON.stringify([...ui.watch]));
}
function toggleWatch(id) {
  if (ui.watch.has(id)) ui.watch.delete(id);
  else ui.watch.add(id);
  saveWatch();
  render();
  if (ui.detailId) renderSheet();
}

// Plain-English verdict for one asset.
function verdict(a) {
  if (a.premiumPct == null) {
    if (a.underlyingNote && a.underlyingNote.startsWith('Private')) {
      return { cls: 'na', text: 'Private company — there is no Wall Street stock to compare it with, so no gap is shown.' };
    }
    if (a.underlyingNote && a.underlyingNote.includes('Korean won')) {
      return { cls: 'na', text: 'This stock trades in Korean won, not dollars — shown for reference, no gap is computed.' };
    }
    return { cls: 'na', text: a.underlyingNote || 'Gap unavailable right now.' };
  }
  const abs = Math.abs(a.premiumPct);
  const pct = abs.toFixed(1) + '%';
  if (abs < 0.05) return { cls: 'flat', text: 'Same price as the real stock, give or take a few cents.' };
  if (a.premiumPct > 0) {
    return { cls: 'pricier', text: `On-chain buyers are paying ${pct} EXTRA vs the real stock` };
  }
  return { cls: 'cheaper', text: `${pct} CHEAPER on-chain right now vs the real stock` };
}

function gapPill(a) {
  if (a.premiumPct == null) return '<span class="gap-pill na">no gap</span>';
  const abs = Math.abs(a.premiumPct);
  if (abs < 0.05) return '<span class="gap-pill flat">≈ 0%</span>';
  const sign = a.premiumPct > 0 ? '+' : '−';
  return `<span class="gap-pill ${a.premiumPct > 0 ? 'pricier' : 'cheaper'}">${sign}${abs.toFixed(1)}%</span>`;
}

function sparklineSvg(a) {
  const pts = a.sparkline7d;
  if (!pts || pts.length < 2) return '';
  const w = 96, h = 36, pad = 3;
  let min = Math.min(...pts), max = Math.max(...pts);
  if (max - min < 1e-9) { max += 1; min -= 1; }
  const step = (w - 2 * pad) / (pts.length - 1);
  // Downsample to at most ~60 points for a light SVG.
  const stride = Math.max(1, Math.floor(pts.length / 60));
  const coords = [];
  for (let i = 0; i < pts.length; i += stride) {
    coords.push(`${(pad + i * step).toFixed(1)},${(h - pad - ((pts[i] - min) / (max - min)) * (h - 2 * pad)).toFixed(1)}`);
  }
  const color = a.premiumPct == null ? '#8aa294' : a.premiumPct > 0 ? '#d64545' : '#0e9f6e';
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Token price, last 7 days">
    <polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/></svg>`;
}

function cardHtml(a) {
  const v = verdict(a);
  const starred = ui.watch.has(a.id);
  const chg = a.change24hPct == null ? '' :
    `<span class="chg ${a.change24hPct >= 0 ? 'up' : 'down'}">${a.change24hPct >= 0 ? '▲' : '▼'} ${Math.abs(a.change24hPct).toFixed(1)}% today</span>`;
  return `
  <article class="card" data-id="${esc(a.id)}" tabindex="0" role="button" aria-label="${esc(a.name)} details">
    <div class="card-top">
      <img src="${esc(a.image)}" alt="" width="30" height="30" loading="lazy" onerror="this.style.display='none'">
      <div>
        <div class="card-name">${esc(a.name.replace(/ xStock$/i, ''))}</div>
        <div class="card-sym">${esc(a.symbol)}${a.underlyingTicker ? ' · real stock: ' + esc(a.underlyingTicker) : ''}</div>
      </div>
      <button class="star ${starred ? 'on' : ''}" data-star="${esc(a.id)}" aria-label="Toggle watchlist">${starred ? '★' : '☆'}</button>
      ${gapPill(a)}
    </div>
    <p class="verdict ${v.cls}">${esc(v.text)}</p>
    <div class="prices">
      <div class="price-block">
        <div class="label">Token price</div>
        <div class="value">${fmtUsd(a.tokenPrice)}</div>
      </div>
      <div class="price-block">
        <div class="label">Stock price</div>
        <div class="value">${a.underlying ? fmtUsd(a.underlying.price) : 'n/a'}${a.underlying && a.underlying.currency !== 'USD' ? ` <small>${esc(a.underlying.currency)}</small>` : ''}</div>
      </div>
      ${sparklineSvg(a)}
    </div>
    <div style="margin-top:6px">${chg}<span style="float:right;color:var(--dim);font-size:11px">CoinGecko · Yahoo · Solana</span></div>
  </article>`;
}

function byAbsGap(list) {
  return [...list].sort((x, y) => {
    const ax = x.premiumPct == null ? -1 : Math.abs(x.premiumPct);
    const ay = y.premiumPct == null ? -1 : Math.abs(y.premiumPct);
    return ay - ax;
  });
}

function bindCards(root) {
  root.querySelectorAll('.card').forEach((el) => {
    el.addEventListener('click', (ev) => {
      const star = ev.target.closest('[data-star]');
      if (star) { toggleWatch(star.dataset.star); return; }
      openSheet(el.dataset.id);
    });
  });
}

function render() {
  const p = ui.payload;
  if (!p) return;

  // Market banner
  const banner = document.getElementById('market-banner');
  if (p.market.open) {
    banner.className = 'banner open';
    document.getElementById('banner-emoji').textContent = '🔔';
    document.getElementById('banner-title').textContent = 'Wall Street is open';
    document.getElementById('banner-sub').textContent =
      `Both prices below are live right now (${p.market.nyTime}). Any gap is on-chain demand pricing the stock differently, in real time.`;
  } else {
    banner.className = 'banner closed';
    document.getElementById('banner-emoji').textContent = '🌙';
    document.getElementById('banner-title').textContent = 'Wall Street is closed — tokens keep trading';
    document.getElementById('banner-sub').textContent =
      `Stock prices are frozen at the last close (${p.market.nyTime}). Tokens trade on Solana 24/7, so the gap you see is overnight news being priced in.`;
  }

  // Freshness line
  const stale = p.sources.coingecko.stale || p.sources.yahoo.stale;
  document.getElementById('freshness').innerHTML =
    `Prices as of ${fmtTime(p.pricesAsOf)}` +
    (stale ? ' · <span class="stale">showing saved data while fresh prices load</span>' : ' · live');

  // Home: all assets by |gap|
  const home = document.getElementById('cards');
  home.innerHTML = byAbsGap(p.assets).map(cardHtml).join('');
  bindCards(home);

  // Alerts: beyond threshold
  const alerted = byAbsGap(p.assets.filter(
    (a) => a.premiumPct != null && Math.abs(a.premiumPct) >= ui.threshold,
  ));
  const badge = document.getElementById('alert-badge');
  badge.textContent = alerted.length;
  badge.classList.toggle('hidden', alerted.length === 0);
  const al = document.getElementById('alert-list');
  al.innerHTML = alerted.length
    ? alerted.map(cardHtml).join('')
    : `<div class="empty"><span class="big">😌</span>No token is beyond a ${ui.threshold}% gap right now.<br>Token and stock prices are tracking each other closely.</div>`;
  bindCards(al);

  // Watchlist
  const watched = byAbsGap(p.assets.filter((a) => ui.watch.has(a.id)));
  const wl = document.getElementById('watch-list');
  wl.innerHTML = watched.length
    ? watched.map(cardHtml).join('')
    : `<div class="empty"><span class="big">⭐</span>Nothing here yet.<br>Tap the ☆ on any token and it will live on this tab.</div>`;
  bindCards(wl);
}

// ---------------------------------------------------------------------------
// Detail bottom sheet
// ---------------------------------------------------------------------------

function openSheet(id) {
  ui.detailId = id;
  renderSheet();
  document.getElementById('sheet-overlay').classList.remove('hidden');
  document.getElementById('sheet').classList.remove('hidden');
}
function closeSheet() {
  ui.detailId = null;
  document.getElementById('sheet-overlay').classList.add('hidden');
  document.getElementById('sheet').classList.add('hidden');
}

function renderSheet() {
  const a = ui.payload && ui.payload.assets.find((x) => x.id === ui.detailId);
  if (!a) return;
  const v = verdict(a);
  const sol = a.solana;
  const starred = ui.watch.has(a.id);
  const solRows = sol
    ? `<div class="kv"><span class="k">Tokens in existence (Solana)</span><span class="v">${sol.supply == null ? 'n/a' : fmtBig(sol.supply) + ' ' + esc(a.symbol)}<small>${sol.supply == null ? (sol.supplyError ? 'Solana RPC: ' + esc(sol.supplyError) : 'still loading') : 'via Solana RPC · ' + fmtTime(sol.supplyAt)}</small></span></div>
       <div class="kv"><span class="k">Solana mint address</span><span class="v"><a href="https://solscan.io/token/${esc(sol.mint)}" target="_blank" rel="noopener"><code>${esc(sol.mint)}</code></a><small>tap to verify on Solscan</small></span></div>`
    : `<div class="kv"><span class="k">On Solana</span><span class="v">n/a<small>no mint resolved yet</small></span></div>`;

  document.getElementById('sheet-body').innerHTML = `
    <h3>${esc(a.name)}</h3>
    <div class="sheet-sym">${esc(a.symbol)}${a.underlyingTicker ? ' · tracks ' + esc(a.underlyingTicker) : ''}</div>
    <p class="verdict ${v.cls}">${esc(v.text)}</p>
    <div class="kv"><span class="k">Token price</span><span class="v">${fmtUsd(a.tokenPrice)}<small>CoinGecko</small></span></div>
    <div class="kv"><span class="k">Real stock price</span><span class="v">${a.underlying ? fmtUsd(a.underlying.price) + ' ' + esc(a.underlying.currency) : 'n/a'}<small>${a.underlying ? 'Yahoo Finance · ' + new Date(a.underlying.asOf).toLocaleString('en-GB') : esc(a.underlyingNote || '')}</small></span></div>
    <div class="kv"><span class="k">The gap</span><span class="v">${a.premiumPct == null ? 'n/a' : (a.premiumPct >= 0 ? '+' : '−') + Math.abs(a.premiumPct).toFixed(2) + '%'}<small>token ÷ stock − 1</small></span></div>
    <div class="kv"><span class="k">Change today (token)</span><span class="v">${a.change24hPct == null ? 'n/a' : (a.change24hPct >= 0 ? '+' : '') + a.change24hPct.toFixed(2) + '%'}<small>CoinGecko · 24h</small></span></div>
    <div class="kv"><span class="k">Traded in last 24h</span><span class="v">${fmtUsd(a.volume24h, 0)}<small>CoinGecko</small></span></div>
    <div class="kv"><span class="k">Total token value</span><span class="v">${fmtUsd(a.marketCap, 0)}<small>CoinGecko · market cap</small></span></div>
    ${solRows}
    <div class="star-row">
      <button class="star-big ${starred ? 'on' : ''}" id="sheet-star">${starred ? '★ Watching — tap to remove' : '☆ Add to my watchlist'}</button>
    </div>
    <div class="explainer">
      <strong>What am I looking at?</strong>
      <p>An <b>xStock</b> is a crypto token on Solana that tracks a real company's share price — one token is meant to be worth one share. Because the token trades around the clock while Wall Street keeps office hours, the two prices drift apart. That drift is <b>the gap</b>.</p>
      <p>A <span style="color:#d64545;font-weight:700">red gap</span> means on-chain buyers are paying more than the share costs on Wall Street. A <span style="color:#0e9f6e;font-weight:700">green gap</span> means the token is cheaper than the share right now. Neither is a promise — gaps can snap shut or widen.</p>
      <p>Some tokens track <b>private companies</b> like SpaceX or Anthropic. They have no public stock at all, so Pocket never invents a comparison for them — you'll see "no gap" instead. SK Hynix trades in Korean won, so it gets no dollar gap either.</p>
    </div>
    <p class="cg-credit">Data powered by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko API</a></p>`;
  document.getElementById('sheet-star').addEventListener('click', () => toggleWatch(a.id));
}

// ---------------------------------------------------------------------------
// Tabs, chips, polling
// ---------------------------------------------------------------------------

document.querySelectorAll('.tabbtn').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.tab = btn.dataset.tab;
    document.querySelectorAll('.tabbtn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + ui.tab));
    window.scrollTo(0, 0);
  });
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    ui.threshold = Number(chip.dataset.th);
    document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    render();
  });
});

document.getElementById('sheet-close').addEventListener('click', closeSheet);
document.getElementById('sheet-overlay').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

async function poll() {
  try {
    const res = await fetch('/api/assets');
    ui.payload = await res.json();
    render();
    if (ui.detailId) renderSheet();
  } catch {
    document.getElementById('freshness').textContent = 'Server unreachable — retrying…';
  }
}

poll();
setInterval(poll, 60_000);
