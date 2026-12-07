# xStock Pocket

**Tokenized stocks trade around the clock. Wall Street doesn't — and Pocket
shows you what that costs (or saves) you, in plain English.**

xStock Pocket is a mobile-first web app for ordinary people — no charts
degree required. For each of the top 30 tokenized stocks (xStocks, on
Solana) it shows two prices side by side: what the **token** costs on-chain
and what the **real share** costs on Wall Street, and turns the difference
into one friendly sentence:

> *"On-chain buyers are paying 1.9% EXTRA vs the real stock"*
> *"1.9% CHEAPER on-chain right now"*

- **Home** — every token sorted by the size of its gap, with a 7-day price
  sparkline and a banner that says out loud whether Wall Street is open or
  closed right now (when it's closed, stock prices are frozen at the last
  close while tokens keep trading — the gap is overnight news, priced live).
- **Alerts** — pick a threshold (0.5% / 1% / 2% / 3%) and see every token
  currently beyond it, with a badge count on the tab.
- **Watchlist** — star the tokens you care about; they stay on your device
  (localStorage, no account) with their live gap status.
- Tap any card for a detail sheet: every number with its source labelled,
  the token's supply and mint address on Solana, and a short
  *"What am I looking at?"* explainer.

Honesty rules, enforced in code: unavailable data shows **n/a with the
reason** — numbers are never invented. Tokens tracking **private companies**
(SpaceX, Anthropic) have no public stock, so they never get a gap. SK Hynix
trades in Korean won, so it gets no dollar gap either.

## Install & run

Requires **Node.js 22+**. There are **no dependencies** — the server uses
only Node's built-in modules.

```bash
git clone <this repo>
cd xstock-pocket
node server.js          # or: npm start
```

Then open <http://localhost:8791> — ideally on your phone, or in a phone-sized
browser window. It is a PWA-style shell (`manifest.json`, standalone display),
so it can be added to a home screen.

Configuration is entirely optional and read from the environment (copy
`.env.example` to `.env` if you want a reference — the app reads real
environment variables, not the file):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8791` | Port to listen on |
| `COINGECKO_API_KEY` | *(unset)* | Optional CoinGecko API key. The app works fully without it; a key only raises rate limits. |
| `COINGECKO_API_TIER` | `demo` | Tier of the key above: `demo` (Demo/free keys — public host, `x-cg-demo-api-key` header) or `pro` (Analyst/paid keys — `pro-api.coingecko.com`, `x-cg-pro-api-key` header). The Analyst key issued for this hackathon is a **pro**-tier key. |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Solana JSON-RPC endpoint |
| `DATA_DIR` | `./data` | Where the mint-address cache is stored |

No API keys are required and none are committed to this repository.

## How CoinGecko API is used

CoinGecko is the **core data source** of this product — the xStock universe
and all token market data come from it:

- `GET /coins/markets?category=xstocks-ecosystem&sparkline=true` — one
  batched call returns the whole tokenized-stock universe (~130 coins) with
  USD price, 24h change, 24h volume, market cap and the **7-day price
  sparkline** drawn on every card. Pocket tracks the top 30 by market cap.
  The response is cached server-side for a full 120-second refresh cycle, so
  the public API is never polled per-coin or per-visitor.
- `GET /coins/{id}` — per-coin detail, fetched lazily and sparingly (top 20
  coins, one call at a time, results cached permanently on disk) to obtain
  each xStock's contract/platform addresses — including its **Solana mint
  address**, which keys all of the on-chain data below.

Both calls retry inside the refresh cycle on HTTP 429/5xx (waits of 15 s,
30 s, 60 s, honouring `Retry-After`) and every upstream failure is logged
with its status and URL — public-API throttling delays data but can never
stall the pipeline or blank the page.

Underlying equity prices come from Yahoo Finance's public chart API
(`regularMarketPrice`: live during US hours, last close otherwise), which is
the reference leg of the gap calculation: **gap = token ÷ stock − 1**.

> Data powered by CoinGecko API — <https://www.coingecko.com>

## How Solana is used

Solana is where xStocks actually live and trade around the clock, so Pocket
reads the chain directly (keyless public mainnet JSON-RPC, no intermediary
API):

- Each xStock's **Solana mint address** (from CoinGecko's platform data) is
  queried with `getTokenSupply` to show how many tokens exist on Solana —
  shown in the detail sheet, refreshed every 10 minutes.
- The mint address links out to Solscan from the detail sheet, so every
  on-chain number can be verified independently.
- If the RPC is unreachable, the sheet says **n/a** and shows the RPC's
  error — it never guesses a supply figure.

## Architecture

```
server.js            zero-dependency HTTP server (static UI + /api/assets + /healthz)
lib/config.js        env-driven configuration, ticker override map
lib/coingecko.js     markets list (with 7d sparkline) + per-coin detail (mint resolution)
lib/yahoo.js         underlying equity quotes + ticker derivation
lib/solana.js        mainnet JSON-RPC: token supply
lib/state.js         refresh cycles, mint cache, seed loading, payload builder
public/              vanilla HTML/CSS/JS mobile app (no build step, no CDN, no webfonts)
data/                runtime cache: mints.json (git-ignored)
seed/seed.json       committed cold-start snapshot of a real /api/assets payload
```

Cold start: a fresh deploy has no caches, so the seed snapshot is loaded as
the initial state **with its original timestamps** — the app renders real
numbers immediately, honestly flagged as saved/stale, until the first
successful live fetch replaces them source by source. The screen never
renders empty.

Refresh cadence: prices every 120 s (one CoinGecko call + batched Yahoo
calls), Solana supply every 10 min. Ticker derivation: `TSLAX → TSLA`
(symbol minus the trailing X), with an explicit override map for the
exceptions — wrapped variants share their base underlying, SK Hynix maps to
`000660.KS` (KRW, so no USD gap is computed), and private companies (SpaceX,
Anthropic) are mapped to *no* underlying at all: Yahoo has unrelated
listings under their would-be tickers, and showing a gap against the wrong
company would be a fabricated number.

## Screenshots

Phone viewport (390 × 844), live data:

| Home — biggest gaps | Gap alerts | Token detail sheet |
|---|---|---|
| ![Home](screenshots/home.png) | ![Alerts](screenshots/alerts.png) | ![Detail](screenshots/detail.png) |

## License

MIT — see [LICENSE](LICENSE).

Data powered by CoinGecko API.
