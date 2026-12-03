# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/deriheksa/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/deriheksa/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for [token-radar-01 on make.fun](https://make.fun/bounty/token-radar-01): values every pre-token DefiLlama protocol from the record of protocols that already launched a token, ranks them, and gives each a costed, timed farm plan and a verdict net of fees.

Values every pre-token DefiLlama protocol from the record of protocols that already launched a token, ranks them, and gives each a costed, timed farm plan and a verdict net of fees.

## Run
    node main.ts --input <snapshot.json|directory> [--output <dir>]   # Node >= 22.18, no dependencies, no network
    # defaults: --input /input/snapshot.json, --output $MAKEFUN_OUTPUT_DIR or /output
Writes `board.json` and `data.js` to the output directory, plus `dossier.json` (via vendor/makefun-board.ts). Open `dashboard/index.html` (works from file://). `dashboard/model.js` is the one model file: main.ts and the page both run it, and the page re-prices every row on load (Audit page: "Re-run all term tests" repeats the whole selection in the browser).

## Method
- Ledger: every protocol is placed in exactly one group with the rule that decided it (token, exchange, bridge, wrapped/staked, versioned, parent has a token, ranked).
- Value if a token launches: ridge regression of log(market cap / TVL) on size, revenue (only if the snapshot has it), category, age, growth. A term stays only if it lowers the held-out miss in leave-one-out AND walk-forward tests and its sign holds in 90% of 100 bootstrap refits.
- Token odds: ridge-logistic share of peers that record a token, with years listed required. Launch odds for a window of 1, 2 or 3 years are (F(age+window) - F(age)) / (1 - F(age)). Terms are kept by the same rule on Brier score.
- Range: leave-one-out residual quantiles, widened only if the first half of walk-forward misses, then tested on the unseen second half. The real coverage is printed.
- Rank range and coefficient standard errors: 200 bootstrap refits (seed 20261114).
- Verdict: FARM needs a profit even at the P25 value and at least the chosen $/hour; THIN clears costs only; SKIP means fees and T-bill income exceed the drop.
- Assumptions (not snapshot data): gas per chain, T-bill rate, off-list odds factor, drop share. All are listed on the Audit page and in board.json.
- Calibration (real snapshot, 2026-11-14): the drop share is 14% of the token value, inside the 10-20% of supply the largest airdrops have set aside for users. At 7% no row was FARM (0 of 213); at 20% it was 51. The T-bill stays 4% and gas stays the per-chain table, so FARM is 20 of 213 rows (9.4%) at the defaults, all of them small (TVL $5-11M) early protocols on cheap chains. The off-list factor (0.5) is inert on this snapshot: it carries no parent data, so 0 rows are off-list.
- Missing listing date: 113 protocols report none, and 79% of them already record a token, so age 0 ("brand new") is wrong. Their model age is the median dated age (1.85 years); the page shows the date as unknown and the audit counts them. With age 0 the odds model was anti-predictive on walk-forward (Brier 0.42 vs base 0.25, AUC 0.32); with the median age it beats the base rate (Brier 0.21 vs 0.37, AUC 0.65).
- Bridge grouping: the snapshot has three bridge categories (Bridge, Canonical Bridge, Cross Chain Bridge). All three are grouped as bridges; only "Bridge" was matched before, so Base Bridge (TVL $2.7B) was ranked #1 as a candidate.

## Real snapshot (2026-11-14, 758 protocols)
- 213 ranked (40/40 watchlist), 416 with a token, 44 bridge, 42 exchange, 43 wrapped/staked. Value model keeps size + category: held-out miss x3.59 (leave-one-out) / x3.61 (walk-forward) vs flat x4.60 / x5.29. Odds model keeps age + size + growth + category: Brier 0.195 / 0.209 vs base 0.248 / 0.370; held-out quintiles rise 22/16/29/38/47%, AUC 0.65. Printed P25-P75 covered 52% and P10-P90 74% on the unseen half (stated 50% / 80%). Audit 22/22. Top implied values: Sentora Curator $29.9M, Steakhouse Financial $29.5M, Veda $23.3M, Gauntlet $22.1M, USDD $19.3M.

## Audit
main.ts runs 22 checks (invariants, held-out tests, placebo tests with shuffled targets, rank stability, agreement with simpler models) and writes them to board.json; the Audit page shows each one, including failures. `test/` has a synthetic snapshot generator (never ship its output), an edge-case generator and a Playwright smoke test.

## Colours (both themes pass WCAG AA for text, most pass AAA)
Dark: bg #0b1017, panel #111923, raised #182230, text #e9eff7, muted #9db0c6, link #7db4ff, money gold #f3b94d, FARM mint #4fd8ab, SKIP coral #f27585, watchlist violet #b8a2ff.
Light: bg #f5f1e8, panel #fffdf7, raised #efe9db, text #1b2531, muted #4f5d6f, link #1b57b8, money #8a5300, FARM #0a6e51, SKIP #b0261e, watchlist #5a3fb0.

Odds are history, not a forecast. Not financial advice.
