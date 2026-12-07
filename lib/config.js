'use strict';

const path = require('node:path');

// Central configuration. Everything has a keyless default: the app must run
// with zero environment variables set. (Pattern copied from the sibling
// xStock Premium Radar repo; this repo is fully self-contained.)

const coingeckoApiKey = process.env.COINGECKO_API_KEY || '';
const coingeckoTier = process.env.COINGECKO_API_TIER === 'pro' ? 'pro' : 'demo';
const coingeckoPro = Boolean(coingeckoApiKey) && coingeckoTier === 'pro';

module.exports = {
  port: Number(process.env.PORT || 8791),

  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),

  coingeckoApiKey,
  coingeckoTier,
  coingeckoBase: coingeckoPro
    ? 'https://pro-api.coingecko.com/api/v3'
    : 'https://api.coingecko.com/api/v3',
  coingeckoCategory: 'xstocks-ecosystem',

  // Committed cold-start seed (a real /api/assets payload captured from a
  // live run). Loaded as the initial state so a fresh deploy never renders
  // an empty screen; replaced by live data on the first successful fetch.
  seedPath: path.join(__dirname, '..', 'seed', 'seed.json'),

  solanaRpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',

  trackCount: 30,
  detailCount: 20,

  priceRefreshMs: 120_000,
  solanaRefreshMs: 600_000,

  // Underlying-ticker overrides, keyed by CoinGecko coin id.
  // Default derivation: symbol.toUpperCase() minus the trailing "X".
  // `null` means "no public underlying exists — never fabricate one".
  tickerOverrides: {
    // SpaceX and Anthropic are private companies — no public stock exists,
    // so they never get a premium.
    'spacex-xstocks': null,
    'anthropic-xstock': null,
    // SK Hynix trades in Seoul in KRW (000660.KS); shown for reference,
    // no USD premium is computed.
    'sk-hynix-xstock': '000660.KS',
  },
};
