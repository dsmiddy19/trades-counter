# Trades Lab

Independent private research for Trades Counter build 2026.11.25.1.
No changes to the trading dashboard or its browser-local research history.

## Setup
Create a private repository named `dsmiddy19/trades-lab` with an initialized `main` branch, and grant the GitHub connection access to it. Copy only the `lab/` directory and `.github/workflows/trades-lab.yml` from this branch. Do not make the existing public Trades Counter repository private or enable Pages for the lab. No API credentials are needed. The collector job is disabled unless it runs on main in that exact private repository. Public branch pushes run synthetic tests only.

## Daily research
The workflow runs weekdays at 4:45 PM America/New_York (DST-aware). It retrieves ETH-USD execution pages for 9 AM–4:30 PM; the production session remains 9:30 AM–4 PM. The first 30 minutes provide warm-up and the last 30 minutes provide outcome coverage. This is a bounded after-session historical replay, not continuous streaming or an actual log of your browser decisions. Scheduled starts can be delayed.

Every accepted tape has a trade on either side of the requested interval, contiguous execution IDs, valid trade values, chronological ordering and no conflicting duplicates. Failed checks prohibit replay. Pagination is bounded to 600 pages, with rate pacing, retry/backoff and a 15-minute job timeout. Data may still be unavailable, so review the daily coverage report. The manual run accepts a session date within the last 24 hours; it cannot recover arbitrary old days.

## Research
- Versioned 15m rolling aggressive base-volume ratio, VWAP, $1,000 execution filter and 1,000-base-unit dominant volume.
- One-second reconstructed observations; ratio changes, threshold persistence, incoming versus expired rolling volume, first crossing episodes, and simultaneous agreement at entry.
- Forward 5/15/30m price and VWAP checkpoints.
- Ordered trade-path TP/SL first-hit, 30m timeout, MFE/MAE and illustrative fees/slippage.
- Qualified replay uses production numerical indicator formulas, prior closed bars and reconstructed current partial candles, historical calendar commits published by signal time, and the existing session/vote gates.
- 15m fixed-grid directional baseline. It is exploratory, not matched for volatility or other conditions.
- Missing input data cannot produce qualified entries. Reconstructed qualification is not identical to actual browser update timing; no manual macro overrides, no higher-timeframe advisory context, no futures fills, funding, liquidation, leverage or actual orders.
- Defaults: ETH-USD, 1.65 threshold, 0.5% TP, 1.5% SL, 0.06% fee and 0.02% slippage per side. One simulated qualified position at a time.

## Outputs and budget
The private repo retains daily research.json, coverage.json, inputs.json and report.md files in lab-results/YYYY-MM-DD/. GitHub Actions run summaries show the headline report; compressed evidence is retained as a private artifact for 14 days. No public reports or data. Do not redistribute Coinbase market data or derived results. Monitor usage in GitHub billing; private Actions compute and artifacts may consume quota or incur charges. No paid infrastructure was provisioned.

A five-session pilot is the next validation milestone. Verify complete daily tapes and compare independent replay to browser observations before moving any research UI or changing strategy. The collector has not yet been validated against a real full session.
