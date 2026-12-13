# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/deriheksa/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/deriheksa/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for [token-radar-01 on make.fun](https://make.fun/bounty/token-radar-01): values every pre-token DefiLlama protocol from the record of protocols that already launched a token, ranks them, and gives each a costed, timed farm plan and a verdict net of fees.


## Run
    node main.ts --input <snapshot.json|directory> [--output <dir>]   # Node >= 22.18, no dependencies, no network
    # defaults: --input /input/snapshot.json, --output $MAKEFUN_OUTPUT_DIR or /output
Writes `board.json` and `data.js` to the output directory, plus `dossier.json` (via vendor/makefun-board.ts). Open `dashboard/index.html` (works from file://). `dashboard/model.js` is the one model file: main.ts and the page both run it, and the page re-prices every row on load (Audit page: "Re-run all term tests" repeats the whole selection in the browser).

## Method
- Ledger: every protocol is placed in exactly one group with the rule that decided it (shares a token with a larger protocol, token, exchange, bridge, wrapped/staked, versioned, ranked). There is no off-list group: the snapshot has no parent table and no untokened protocol's name or slug matches a tokened protocol's, so the off-list rule was removed rather than guess at families.
- Value if a token launches: ridge regression of log(market cap / TVL) on size, revenue (only if the snapshot has it), category, age, growth. A term stays only if it lowers the held-out miss in leave-one-out AND walk-forward tests and its sign holds in 90% of 100 bootstrap refits.
- Token odds: ridge-logistic share of peers that record a token, with years listed required. Launch odds for a window of 1, 2 or 3 years, or lifetime (until the oldest cohort's age, 5.1 years here), are (F(age+window) - F(age)) / (1 - F(age)). One term is catshare: the share of same-category peers that already record a token (leave-one-out, logit). Terms are kept by the same rule on Brier score.
- Range: leave-one-out residual quantiles, widened only if the first half of walk-forward misses, then tested on the later half. The real coverage is printed.
- Rank range and coefficient standard errors: 200 bootstrap refits (seed 20261114).
- Verdict: FARM (Standard) needs the drop net of fees to beat the T-bill and clear at least the chosen $/hour; Strict also needs a profit even at the P25 value. THIN clears costs only; SKIP means fees and T-bill income exceed the drop. The default ticket is a plan size (0.02% of TVL, $1K-$10K).
- Assumptions (not snapshot data): gas per chain, T-bill rate, drop share. All are listed on the Audit page and in board.json.
- Calibration (real snapshot, 2026-11-14): the drop share is 7% of the token value (the largest airdrops set aside 10-20% of supply for users; 7% is the cautious default). At the defaults (plan-size ticket, 7% dropped, 12 weeks, lifetime window, Standard rule) FARM is 12 of 213 rows (5.6%). The T-bill stays 4% and gas stays the per-chain table. No off-list rule: 0 name-prefix and 0 slug-prefix matches among 205 untokened candidates, and the only two name matches (Gate SOL, SolvBTC LSTs) are wrapped/staked products, so they are grouped as wrapped before any family rule.
- Missing listing date: 113 protocols report none, and 79% of them already record a token, so age 0 ("brand new") is wrong. Their model age is the median dated age (1.85 years); the page shows the date as unknown and the audit counts them. With age 0 the odds model was anti-predictive on walk-forward (Brier 0.42 vs base 0.25, AUC 0.32); with the median age it beats the base rate (Brier 0.203 vs 0.370, AUC 0.68).
- Bridge grouping: the snapshot has three bridge categories (Bridge, Canonical Bridge, Cross Chain Bridge). All three are grouped as bridges; only "Bridge" was matched before, so Base Bridge (TVL $2.7B) was ranked #1 as a candidate.

## Real snapshot (2026-11-14, 758 protocols)
- 213 ranked (40/40 watchlist), 309 with a token, 107 sharing a token with a larger protocol, 44 bridge, 42 exchange, 43 wrapped/staked. Value model keeps size + category: held-out miss x3.59 (leave-one-out) / x3.61 (walk-forward) vs flat x4.60 / x5.29. Beside the all-comparables x3.61, the clean-subset walk-forward miss is x2.74 on 34 of 45 comps, where clean means cap/TVL between its 10th and 90th percentiles, a rule fixed before measuring. Odds model keeps age + size + growth + catshare: Brier 0.193 / 0.203 vs base 0.248 / 0.370; held-out quintiles rise 14/24/26/41/47%, AUC 0.68. Lifetime window (to the oldest cohort's age, 5.1 years) is the default; 1, 2 and 3 years are one click away. Printed P25-P75 covered 52% and P10-P90 74% on the later half (stated 50% / 80%). Audit 23/23. FARM is 12 of 213 at the defaults (plan-size ticket, 7%, 12 weeks, lifetime, Standard). Top implied values: Sentora Curator $33.1M, Steakhouse Financial $32.1M, Veda $27.4M, USDD $24.0M, Gauntlet $23.1M. Top lifetime odds: USDD 66%, Veda 65%, Sentora Curator 63%.

## Validation caveats
- Selection caveat: terms were selected on the full dev snapshot, so the printed walk-forward miss is not a nested estimate; re-picking terms inside each train block gives a worse walk-forward miss.
- Against a flat cap/TVL multiple, log-MAE is 13.2% lower walk-forward and 12.2% lower leave-one-out (paired bootstrap CIs below zero).
- 22 of the 90 priced comparables have no listing date; 17 fall in the walk-forward test half, where their median miss is x6.11 vs x2.78 for dated comparables, so the printed walk-forward miss is sensitive to the order of median-age rows.
- Catshare excludes the row itself but is computed over the full snapshot pool; recomputing it train-only moves walk-forward Brier 0.20277 to 0.20215.
- Range quantiles come from all 90 leave-one-out residuals, so the later-half coverage is a sensitivity check, not a fully independent test; calibrating from the first 45 changes P25-P75 coverage from 12/23 to 11/23 and leaves P10-P90 at 17/23.

## Audit
main.ts runs 23 checks (invariants, held-out tests, placebo tests with shuffled targets, rank stability, agreement with simpler models) and writes them to board.json; the Audit page shows each one, including failures. `test/` has a synthetic snapshot generator (never ship its output), an edge-case generator and a Playwright smoke test.

## Provenance
The design was worked out together with Claude at claude.ai; the code was written in Muse sessions.

## Colours (both themes pass WCAG AA for text, most pass AAA)
Dark: bg #0b1017, panel #111923, raised #182230, text #e9eff7, muted #9db0c6, link #7db4ff, money gold #f3b94d, FARM mint #4fd8ab, SKIP coral #f27585, watchlist violet #b8a2ff.
Light: bg #f5f1e8, panel #fffdf7, raised #efe9db, text #1b2531, muted #4f5d6f, link #1b57b8, money #8a5300, FARM #0a6e51, SKIP #b0261e, watchlist #5a3fb0.

Odds are history, not a forecast. Not financial advice.
