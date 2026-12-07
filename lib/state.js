'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const coingecko = require('./coingecko');
const yahoo = require('./yahoo');
const solana = require('./solana');
const { sleep } = require('./http');

const DATA_DIR = config.dataDir;
const MINTS_FILE = path.join(DATA_DIR, 'mints.json');

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  } catch (err) {
    console.error(`[state] could not persist ${file}: ${err.message}`);
  }
}

const state = {
  markets: [],
  marketsAt: null,
  mints: loadJson(MINTS_FILE, {}), // coinId -> solana mint | null
  underlyings: new Map(), // ticker -> last good Yahoo quote
  underlyingErrors: new Map(), // ticker -> last error message
  solana: new Map(), // mint -> { supply, rawAmount, supplyAt, supplyError }
  sources: {
    coingecko: { lastOk: null, lastError: null },
    yahoo: { lastOk: null, lastError: null },
    solana: { lastOk: null, lastError: null },
  },
  // Seed data fills the state at boot, but until a source's first live
  // success in THIS process its data is reported as stale.
  live: { coingecko: false, yahoo: false, solana: false },
};

function markOk(source) {
  state.sources[source].lastOk = new Date().toISOString();
  state.sources[source].lastError = null;
  state.live[source] = true;
}
function markErr(source, err) {
  state.sources[source].lastError = String(err && err.message ? err.message : err);
}

// ---------------------------------------------------------------------------
// Cold-start seed: a committed snapshot of a real /api/assets payload,
// loaded as the initial state WITH its original timestamps — real numbers
// immediately, honestly badged stale, until live fetches replace them
// per-source.
// ---------------------------------------------------------------------------

function loadSeed() {
  const seed = loadJson(config.seedPath, null);
  if (!seed || !Array.isArray(seed.assets) || seed.assets.length === 0) return;

  state.markets = seed.assets.map((a) => ({
    id: a.id,
    symbol: a.symbol,
    name: a.name,
    image: a.image,
    tokenPrice: a.tokenPrice,
    change24hPct: a.change24hPct,
    volume24h: a.volume24h,
    marketCap: a.marketCap,
    sparkline7d: a.sparkline7d || null,
  }));
  state.marketsAt = seed.pricesAsOf || null;

  for (const source of ['coingecko', 'yahoo', 'solana']) {
    const s = seed.sources && seed.sources[source];
    if (s) {
      state.sources[source].lastOk = s.lastOk || null;
      state.sources[source].lastError = s.lastError || null;
    }
  }

  for (const a of seed.assets) {
    if (a.underlying && a.underlying.ticker) {
      state.underlyings.set(a.underlying.ticker, {
        ticker: a.underlying.ticker,
        price: a.underlying.price,
        currency: a.underlying.currency,
        exchange: null,
        asOf: a.underlying.asOf,
      });
    }
    if (a.solana && a.solana.mint) {
      if (!(a.id in state.mints)) state.mints[a.id] = a.solana.mint;
      if (!state.solana.has(a.solana.mint)) {
        state.solana.set(a.solana.mint, {
          supply: a.solana.supply ?? undefined,
          supplyAt: a.solana.supplyAt || undefined,
          supplyError: a.solana.supplyError || undefined,
        });
      }
    }
  }

  console.log(
    `[seed] loaded ${seed.assets.length} assets as of ${seed.pricesAsOf} ` +
      'as the initial state (shown as stale until the first live fetch lands)',
  );
}

loadSeed();

// ---------------------------------------------------------------------------
// US market hours: regular session 09:30–16:00 America/New_York, Mon–Fri.
// ---------------------------------------------------------------------------

function marketStatus(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  const weekday = get('weekday');
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const isWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
  const open = isWeekday && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
  return { open, nyTime: `${weekday} ${get('hour')}:${get('minute')} ET` };
}

// ---------------------------------------------------------------------------
// Refresh cycles
// ---------------------------------------------------------------------------

function trackedAssets() {
  return state.markets.slice(0, config.trackCount);
}

let priceRefreshRunning = false;
async function refreshPrices() {
  if (priceRefreshRunning) return;
  priceRefreshRunning = true;
  try {
    await refreshPricesInner();
  } finally {
    priceRefreshRunning = false;
  }
}

async function refreshPricesInner() {
  try {
    const markets = await coingecko.fetchMarkets();
    state.markets = markets;
    state.marketsAt = new Date().toISOString();
    markOk('coingecko');
  } catch (err) {
    markErr('coingecko', err);
    console.log(
      `[refresh] coingecko markets failed (${err.message}); ` +
        'keeping last good data and retrying on the next cycle',
    );
    return;
  }

  const tickers = new Map();
  for (const coin of trackedAssets()) {
    const t = yahoo.deriveTicker(coin);
    if (t) tickers.set(t, true);
  }
  const list = [...tickers.keys()];
  let anyOk = false;
  for (let i = 0; i < list.length; i += 4) {
    await Promise.all(
      list.slice(i, i + 4).map(async (ticker) => {
        try {
          const quote = await yahoo.fetchUnderlying(ticker);
          state.underlyings.set(ticker, quote);
          state.underlyingErrors.delete(ticker);
          anyOk = true;
        } catch (err) {
          state.underlyingErrors.set(ticker, String(err.message || err));
        }
      }),
    );
  }
  if (anyOk) markOk('yahoo');
  else if (list.length) markErr('yahoo', new Error(state.underlyingErrors.values().next().value));
}

// Resolve Solana mint addresses for the top-N coins, one CoinGecko detail
// call at a time with wide spacing, persisted to disk.
let mintLoopRunning = false;
async function resolveMints() {
  if (mintLoopRunning) return;
  mintLoopRunning = true;
  try {
    const targets = state.markets
      .slice(0, config.detailCount)
      .filter((c) => !(c.id in state.mints));
    for (const coin of targets) {
      try {
        state.mints[coin.id] = await coingecko.fetchSolanaMint(coin.id);
      } catch (err) {
        console.error(`[mints] ${coin.id}: ${err.message}`);
        await sleep(10_000);
        continue;
      }
      saveJson(MINTS_FILE, state.mints);
      await sleep(6_500);
    }
  } finally {
    mintLoopRunning = false;
  }
}

async function refreshSolana() {
  const targets = state.markets
    .slice(0, config.detailCount)
    .map((c) => ({ coin: c, mint: state.mints[c.id] }))
    .filter((x) => x.mint);
  let anyOk = false;
  for (const { mint } of targets) {
    const prev = state.solana.get(mint) || {};
    try {
      const s = await solana.fetchTokenSupply(mint);
      prev.supply = s.supply;
      prev.rawAmount = s.rawAmount;
      prev.supplyAt = new Date().toISOString();
      prev.supplyError = null;
      anyOk = true;
    } catch (err) {
      prev.supplyError = String(err.message || err);
      markErr('solana', err);
    }
    state.solana.set(mint, prev);
    await sleep(800);
  }
  if (anyOk) markOk('solana');
}

function computePremium(coin) {
  const ticker = yahoo.deriveTicker(coin);
  if (!ticker) return { premiumPct: null, underlying: null, note: 'private' };
  const quote = state.underlyings.get(ticker);
  if (!quote) {
    return {
      premiumPct: null,
      underlying: null,
      note: state.underlyingErrors.has(ticker) ? 'error' : 'loading',
      ticker,
    };
  }
  if (quote.currency !== 'USD') {
    return { premiumPct: null, underlying: quote, note: 'non-usd', ticker };
  }
  const premiumPct = (coin.tokenPrice / quote.price - 1) * 100;
  return { premiumPct, underlying: quote, note: null, ticker };
}

const NOTES = {
  private: 'Private company — no public stock exists, so there is no Wall Street price to compare against and no gap is shown.',
  'non-usd': 'This stock trades in Korean won, not US dollars, so no USD gap is computed.',
  error: 'The Wall Street price is unavailable right now (Yahoo Finance error).',
  loading: 'The Wall Street price is still loading.',
};

function sourceHealth(source, staleAfterMs) {
  const s = state.sources[source];
  const stale =
    !state.live[source] ||
    !s.lastOk ||
    Date.now() - Date.parse(s.lastOk) > staleAfterMs;
  return { lastOk: s.lastOk, lastError: s.lastError, stale };
}

function buildPayload() {
  const assets = trackedAssets().map((coin) => {
    const { premiumPct, underlying, note, ticker } = computePremium(coin);
    const mint = state.mints[coin.id] || null;
    const sol = mint ? state.solana.get(mint) : null;
    return {
      id: coin.id,
      name: coin.name,
      symbol: coin.symbol,
      image: coin.image,
      tokenPrice: coin.tokenPrice,
      change24hPct: coin.change24hPct,
      volume24h: coin.volume24h,
      marketCap: coin.marketCap,
      sparkline7d: coin.sparkline7d || null,
      underlyingTicker: ticker || null,
      underlying: underlying
        ? {
            ticker: underlying.ticker,
            price: underlying.price,
            currency: underlying.currency,
            asOf: underlying.asOf,
          }
        : null,
      underlyingNote: note ? NOTES[note] : null,
      premiumPct,
      solana: mint
        ? {
            mint,
            supply: sol ? sol.supply ?? null : null,
            supplyAt: sol ? sol.supplyAt ?? null : null,
            supplyError: sol ? sol.supplyError ?? null : null,
          }
        : null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    market: marketStatus(),
    pricesAsOf: state.marketsAt,
    sources: {
      coingecko: sourceHealth('coingecko', 5 * 60_000),
      yahoo: sourceHealth('yahoo', 10 * 60_000),
      solana: sourceHealth('solana', 30 * 60_000),
    },
    assets,
  };
}

let started = false;
async function start() {
  if (started) return;
  started = true;
  await refreshPrices();
  resolveMints().then(() => refreshSolana());
  setInterval(async () => {
    await refreshPrices();
    resolveMints();
  }, config.priceRefreshMs);
  setInterval(refreshSolana, config.solanaRefreshMs);
}

module.exports = { start, buildPayload, marketStatus };
