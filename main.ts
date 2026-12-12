// Token launch radar. Node >=22.18:  node main.ts --input <snapshot.json|dir>   (output: $MAKEFUN_OUTPUT_DIR or /output)
// Every figure comes from the snapshot or from a model fitted on it. No network, deterministic.
// The model lives in dashboard/model.js; the dashboard loads the same file and re-prices every row.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildDossier } from './vendor/makefun-board.ts';
import RM from './dashboard/model.js';

type P = { slug: string; name: string; cat: string; chains: string[]; tvl: number; ch7: number; listed: number; age: number; tok: boolean; sym: string; gk: string; mcap: number; rev: number; parent: string | null; wrapOf: string | null };
const arg = (name: string, fallback: string): string => { const at = process.argv.indexOf(`--${name}`); if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!; const eq = process.argv.find((a) => a.startsWith(`--${name}=`)); return eq === undefined ? fallback : eq.slice(name.length + 3); };
const inArg = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : arg('input', process.env.SNAPSHOT ?? '/input');
const SNAP = inArg.endsWith('.json') ? inArg : join(inArg, 'snapshot.json');
const OUT = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? process.env.OUT ?? '/output');
if (!existsSync(SNAP)) { process.stderr.write(`token radar: no snapshot at ${SNAP}: pass --input <snapshot.json|directory>\n`); process.exit(2); }

// ---- 1. Adapter: the ONLY place that knows the snapshot schema (kit input/README.md) ----
// Real snapshot fields: as_of, protocols[].{slug,name,category,chains,tvl_usd,change_7d,mcap_usd,listed_at,gecko_id,symbol}, watchlist.
// Legacy DefiLlama-style names (tvl, listedAt, mcap, asOf) are accepted as fallback so the synthetic test
// generators in test/ keep working; the sealed snapshot carries only the real names.
const j = JSON.parse(readFileSync(SNAP, 'utf8'));
const raw: any[] = Array.isArray(j) ? j : (j.protocols ?? j.data ?? []);
const asOfStr = String(j.as_of ?? j.asOf ?? j.date ?? 'unknown');
const listedSec = (v: any): number => typeof v === 'string' ? (Date.parse(v) / 1000 || 0) : (Number(v) || 0);
const ps: P[] = raw.map((r) => ({
  slug: String(r.slug ?? r.name), name: String(r.name ?? r.slug), cat: String(r.category ?? 'Other'), chains: Array.isArray(r.chains) ? r.chains : [],
  tvl: Math.max(0, Number(r.tvl_usd ?? r.tvl) || 0), ch7: Number(r.change_7d) || 0, listed: listedSec(r.listed_at ?? r.listedAt), age: 0,
  tok: !!((r.symbol && r.symbol !== '-') || r.gecko_id), sym: String(r.symbol ?? '').toUpperCase(), gk: String(r.gecko_id ?? ''), mcap: Number(r.mcap_usd ?? r.mcap) || 0, rev: Number(r.revenue30d ?? r.fees30d) || 0,
  parent: r.parentProtocol ? String(r.parentProtocol).replace('parent#', '') : null, wrapOf: r.wrapOf ?? null,
}));
const NOW = Date.parse(asOfStr) / 1000 || Math.max(0, ...ps.map((p) => p.listed));
const noListed = ps.filter((p) => !p.listed).length;
// Missing listing date is NOT "brand new": 113 protocols report none, and 79% of them already
// record a token. Age 0 would poison the age curve (it puts them all in the youngest 40% the
// walk-forward test scores). The model age for them is the median age of the dated protocols;
// `listed` stays 0 so the page shows the date as unknown and the audit counts them.
const datedAges = ps.filter((p) => p.listed > 0).map((p) => (NOW - p.listed) / 31557600).sort((a, b) => a - b);
const medAge = datedAges.length ? datedAges[Math.floor(datedAges.length / 2)] : 0;
for (const p of ps) { p.age = p.listed ? Math.max(0, NOW - p.listed) / 31557600 : medAge; }
const watch = new Set<string>((j.watchlist ?? []).map(String));
// Token-level ledger: protocols sharing one token (same gecko id or symbol) share one market cap.
// The largest protocol leads; the rest are "shared" and are not independent token records.
// (Diagnose on the real snapshot: no two priced comparables share a token, so this changes no fit — it only labels the ledger honestly.)
const tkey = (p: P) => p.gk || p.sym, tgroups = new Map<string, P[]>();
for (const p of ps) if (p.tok && tkey(p)) { if (!tgroups.has(tkey(p))) tgroups.set(tkey(p), []); tgroups.get(tkey(p))!.push(p); }
const lead = new Map<string, P>([...tgroups].map(([k, m]) => [k, m.reduce((a, b) => (b.tvl > a.tvl || (b.tvl === a.tvl && b.slug < a.slug) ? b : a))]));
const isShared = (p: P) => p.tok && !!tkey(p) && lead.get(tkey(p)) !== p;

// ---- 2. Ledger: every protocol lands in exactly one group, with the rule that put it there ----
const stem = (n: string) => n.toLowerCase().replace(/\s*\bv[1-9]\b.*$/, '').trim();
const tokStems = new Set(ps.filter((p) => p.tok).map((p) => stem(p.name)));
const isWrap = (p: P) => !!p.wrapOf || /liquid (re)?staking|restaked|wrapped/i.test(p.cat) || /^(wrapped|staked|liquid staked)\b/i.test(p.name);
const isVer = (p: P) => /\bv[2-9]\b/i.test(p.name) && tokStems.has(stem(p.name));
const isBridge = (p: P) => /bridge|cross chain/i.test(p.cat), isCex = (p: P) => /^cex$/i.test(p.cat);
// No off-list rule: the snapshot has no parent table, and no untokened protocol's name or slug
// matches a tokened protocol's, so no row is discounted as a family child. (Checked 2026-12-08:
// 0 name-prefix and 0 slug-prefix matches among 205 candidates; the only two name matches are
// wrapped products, excluded before this rule ever ran. The rule was removed, not guessed at.)
const group = (p: P): [string, string] =>
  isShared(p) ? ['shared', `shares the ${p.sym || p.gk} token with ${lead.get(tkey(p))!.name}`] : p.tok ? ['token', p.mcap > 0 ? 'priced comparable' : 'records a token but has no usable market cap'] : isCex(p) ? ['exchange', 'category CEX'] : isBridge(p) ? ['bridge', 'category Bridge'] :
  isWrap(p) ? ['wrapped', 'wrapped or staked product'] : isVer(p) ? ['versioned', 'version of a protocol that has a token'] :
  ['ranked', 'no token, not a derivative'];
const ledger = ps.map((p) => { const [g, r] = group(p); return { slug: p.slug, name: p.name, cat: p.cat, tvl: p.tvl, g, r }; });
const gOf = new Map(ledger.map((l) => [l.slug, l.g]));

// ---- 3. Model data (oldest first, stable ties) and the shared model ----
const oldest = (a: P, b: P) => b.age - a.age || a.slug.localeCompare(b.slug);
const D = (p: P, k: string, v: number) => ({ tvl: p.tvl, ch7: p.ch7, age: p.age, cat: p.cat, nch: p.chains.length, rev: p.rev, [k]: v });
const compsP = ps.filter((p) => p.tok && p.mcap > 0 && p.tvl > 0 && !isWrap(p) && !isBridge(p) && !isCex(p)).sort(oldest);
const poolP = ps.filter((p) => !isWrap(p) && !isBridge(p) && !isCex(p) && !isVer(p)).sort(oldest);
const candP = ps.filter((p) => gOf.get(p.slug) === 'ranked').sort(oldest);
const data = { comps: compsP.map((p) => D(p, 'mcap', p.mcap)), pool: poolP.map((p) => D(p, 'tok', p.tok ? 1 : 0)), cand: candP.map((p) => ({ tvl: p.tvl, ch7: p.ch7, age: p.age, cat: p.cat, nch: p.chains.length, rev: p.rev })) };
const HD = 3; // default window: lifetime, i.e. until the oldest cohort's age (the leaders' reading of the odds)
const M = RM.run(data), bt = RM.boot(M, data, 200, 20261114, HD);
const rnk = (a: number[]) => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = Array(a.length).fill(0); for (let i = 0; i < o.length;) { let k = i; while (k + 1 < o.length && o[k + 1][0] === o[i][0]) k++; for (let m = i; m <= k; m++) r[o[m][1]] = (i + k) / 2; i = k + 1; } return r; };
const spearman = (a: number[], b: number[]) => { const x = rnk(a), y = rnk(b), mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length; let n = 0, dx = 0, dy = 0; x.forEach((v, i) => { n += (v - mx) * (y[i] - my); dx += (v - mx) ** 2; dy += (y[i] - my) ** 2; }); return n / Math.sqrt(dx * dy || 1); };

// ---- 4. Farm plan: a costed, timed plan from the protocol's own category, chain, size, age and recent move. ----
// Gas price per transaction on each chain, in dollars. A chain the table
// does not name costs $0.50 a transaction.
const GAS: Record<string, number> = {
  Ethereum: 6, Arbitrum: 0.3, Base: 0.1, Optimism: 0.15,
  Polygon: 0.05, BSC: 0.15, Solana: 0.02, Avalanche: 0.3,
};
const TBILL = 0.043;
const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(0)}K` : `$${n.toFixed(0)}`);
// The 5th percentile of the 7-day TVL move across the snapshot: the exit trigger.
const ch7q05 = RM.q(ps.filter((p) => p.tvl > 0).map((p) => p.ch7), 0.05);
const evmRe = /ethereum|arbitrum|base|optimism|polygon|bsc|binance|avalanche|linea|scroll|blast|mantle|zksync|gnosis|fantom|sonic|berachain|plasma|monad|mode|manta|celo|taiko|unichain|ink/i;
const LABEL: Record<string, string> = {
  lending: 'Supply and borrow', trade: 'Liquidity and swaps', yield: 'Yield vault',
  rwa: 'Tokenised asset', cdp: 'Mint against collateral', generic: 'Core product',
};

// The chain to farm on: the cheapest gas among the protocol's chains.
// (The snapshot carries no per-chain TVL, so every listed chain is a
// candidate and the cheapest wins. A chain the gas table does not name
// costs $0.50, so it only wins when nothing cheaper is listed. Ties keep
// the earliest chain in the protocol's own list, so the choice is stable.)
function farmChain(p: P): string {
  if (!p.chains.length) return 'its main chain';
  let best = p.chains[0], bestGas = GAS[best] ?? 0.5;
  for (const c of p.chains) {
    const g = GAS[c] ?? 0.5;
    if (g < bestGas) { best = c; bestGas = g; }
  }
  return best;
}

// Which family a protocol belongs to, from its category.
function familyOf(p: P): string {
  if (/cdp|stable/i.test(p.cat)) return 'cdp';
  if (/lend|borrow|curator|capital|credit/i.test(p.cat)) return 'lending';
  if (/dex|swap|perp|deriv|option|amm/i.test(p.cat)) return 'trade';
  if (/yield|vault|farm|stak|restak|liquidity/i.test(p.cat)) return 'yield';
  if (/rwa|real/i.test(p.cat)) return 'rwa';
  return 'generic';
}

function plan(p: P) {
  const ch = farmChain(p);
  const g = GAS[ch] ?? 0.5;
  const kind = /^solana$/i.test(ch) ? 'Solana ' : evmRe.test(ch) ? 'EVM ' : '';
  const gs = `$${g.toFixed(2)}`;
  const fam = familyOf(p);
  const fmt = (v: number) => v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`;
  const ch7Txt = p.ch7 >= 0 ? `up ${p.ch7.toFixed(1)}%` : `down ${(-p.ch7).toFixed(1)}%`;
  const nCh = p.chains.length > 1 ? ` ${p.name} runs on ${p.chains.length} chains; this plan uses ${ch}.` : '';
  const risk: Record<string, string> = {
    lending: 'a lending market stacks other protocols beneath it, so any of them can fail, and borrowing adds liquidation risk. Read the market page, borrow far below the limit, and avoid assets whose yield is mostly paid in an unlisted points token.',
    trade: 'liquidity providers can lose to price moves and perp traders can be liquidated. Use a stable pair, keep leverage at 1x, and read how the protocol counts activity.',
    yield: 'a vault stacks other protocols beneath it, so any of them can fail. Read the strategy page and avoid vaults whose yield is mostly paid in an unlisted points token.',
    rwa: 'a tokenised asset adds an issuer and a legal layer to the smart-contract risk, and redemptions can be slow. Read the redemption terms before you deposit.',
    cdp: 'minting against collateral can be liquidated if the collateral falls, and the minted asset can lose its peg. Keep loan-to-value low and read the liquidation rules.',
    generic: 'any contract can fail and a new product can change its rules. Read the docs and use only what you can afford to lose.' };
  const core: Record<string, string> = {
    lending: `Deposit USDC (or the asset the market names) into ${p.name}'s largest market on ${ch} (${p.name} holds ${fmt(p.tvl)} in TVL). Note whether it compounds and whether the receipt token earns points. Start with a $100 test, then size up to the full ticket.`,
    trade: `Place several swaps or small positions on ${p.name} across different days and keep one stable-pair liquidity position open (${p.name} holds ${fmt(p.tvl)} in TVL on ${ch}). Count distinct days, not volume. Start with a $100 test, then size up.`,
    yield: `Deposit into ${p.name}'s main vault on ${ch}, the one with the most TVL (${p.name} holds ${fmt(p.tvl)} in TVL). Note whether it auto-compounds and whether the receipt token earns points. Start with a $100 test, then size up to the full ticket.`,
    rwa: `Complete any access steps on ${p.name}'s official site, then buy the smallest eligible position and hold it (${p.name} holds ${fmt(p.tvl)} in TVL on ${ch}). Start with a $100 test where the minimum allows.`,
    cdp: `Deposit the cheapest accepted collateral into ${p.name} on ${ch} and mint a small amount of its asset, far from the liquidation limit (${p.name} holds ${fmt(p.tvl)} in TVL). Start with a $100 test, then size up.`,
    generic: `Use ${p.name}'s main feature on ${ch} in small size on separate days (${p.name} holds ${fmt(p.tvl)} in TVL). Start with a $100 test, then size up to the full ticket.` };
  const deep: Record<string, string> = {
    lending: 'Hold the receipt token, or post it where the protocol lists a points boost, but never loop it more than once. A second market lets the same wallet show activity in more than one place.',
    trade: 'Try a second product (an LP position or another pair) so activity looks like a real user, not one repeated action.',
    yield: 'Hold the receipt token, or post it where the protocol lists a points boost, but never loop it more than once. A second vault shows activity in more than one place.',
    rwa: 'Hold through any checkpoint dates and keep the position size steady; programmes like this usually reward holding time.',
    cdp: 'Use the minted asset once somewhere the protocol lists as supported, but do not loop it.',
    generic: 'Touch a second feature so activity looks like a real user.' };
  const ageT = p.age * 365 < 60 ? `${Math.round(p.age * 365)} days` : `${p.age.toFixed(1)} years`;
  const floor = p.tvl * (1 + ch7q05 / 100);
  const S = (tag: string, t: string, d: string, tx: number, fx: number, pw: number, h: number, hw: number, cn: string, tn: string) => ({ tag, t, d, tx, fx, pw, h, hw, cn, tn });
  const steps = [
    S('SETUP', 'Set up a clean wallet', `Create a new ${kind}wallet (a hardware-backed account is best) used only for this farm and keep the seed phrase on paper. Withdraw a few dollars of ${ch}'s gas token to it from an exchange.`, 0, 1, 0, 0.17, 0, '$1.00 (one exchange withdrawal)', '10 min hands-on'),
    S('VERIFY', 'Verify the official app', `Reach ${p.name} from its DefiLlama page (defillama.com/protocol/${p.slug}) or its official accounts, bookmark the app and match the contract addresses against its docs. Before any money moves, check the numbers: TVL is ${fmt(p.tvl)}, ${ch7Txt} over the last 7 days. Never sign an approval from a link sent in a DM.`, 0, 0, 0, 0.08, 0, 'free', '5 min hands-on'),
    S('FUND', `Fund the wallet on ${ch}`, `Withdraw USDC straight to ${ch} from an exchange that supports it, or move it from Ethereum with a large bridge that lists ${ch}.${nCh} Keep a small reserve of gas token.`, 1, 1, 0, 0.17, 0, `$1.00 withdrawal fee + one transaction at about ${gs}`, '10 min hands-on; wait 2-20 minutes to arrive'),
    S('RISK', 'Read the risk first', `Risk: ${risk[fam]}`, 0, 0, 0, 0.17, 0, 'free (reading only; the deposit is the capital at risk)', '10 min hands-on'),
    S('CORE', LABEL[fam], core[fam], 3, 0, 0, 0.25, 0, `3 transactions at about ${gs} on ${ch}`, '15 min hands-on'),
    S('DEEPEN', 'Deepen the footprint', deep[fam], 2, 0, 0, 0.17, 0, `2 transactions at about ${gs} on ${ch}`, '10 min hands-on'),
    S('CADENCE', 'Keep a steady cadence', `${p.name} has run ${ageT} with no token recorded${p.listed ? '' : ' (no listing date reported; the age is the median for the model)'}. Touch the position once a week (a top-up, a claim, a vote) so the wallet shows steady use rather than one deposit.`, 0, 0, 1, 0, 0.083, `1 transaction a week at about ${gs}`, '5 min a week hands-on'),
    S('WATCH', 'Weekly exit check', `Exit rule, checked weekly: withdraw if TVL prints below ${usd(floor)}, which is ${ch7q05.toFixed(1)}% from today's ${usd(p.tvl)} and a week worse than 95% of this snapshot's protocols (its last week was ${p.ch7.toFixed(1)}%); also if withdrawals are paused or the team says a snapshot has already been taken.`, 0, 0, 0, 0, 0.083, 'free', '5 min a week hands-on'),
    S('RECORD', 'Keep a ledger', 'Record the date, transaction hash, asset, amount and dollar value of the deposit and of every top-up, claim and withdrawal. A claim may ask the wallet to prove its history, and a drop is taxable income in many places at its value on the day it arrives.', 0, 0, 0, 0.17, 0, 'free', '10 min hands-on'),
    S('EXIT', 'Exit or claim', 'Exit after the horizon, or at a claim: withdraw, revoke approvals and send the funds back to the exchange or your main wallet. If a token launches, claim only on the official site and never pay to claim.', 3, 0, 0, 0.17, 0, `3 transactions at about ${gs}`, '10 min hands-on'),
  ];
  return { fam, gas: g, steps };
}

// ---- 5. Price and rank every pre-token protocol ----
const bsz = M.evalValue(['size']).b, medMult = Math.exp(RM.q(M.yC, 0.5));
const stdSize = (p: any) => Math.log(Math.max(p.tvl, 1e5) / 1e7), stdAge = (p: any) => Math.log(1 + p.age);
const raws = candP.map((p, i) => {
  const c: any = data.cand[i], pr = M.price(c), implied = pr.ifL * pr.odds[HD], tv = Math.max(p.tvl, 1e5);
  const alt = { flat: medMult * tv * pr.odds[HD], size: Math.exp(RM.dot(bsz, M.F(c, ['size']))) * tv * pr.odds[HD] }, all3 = [implied, alt.flat, alt.size];
  const contrib = M.VS.kept.map((t: string) => { const [a, e] = M.span(M.VS.kept, t); return { term: t, mult: Math.exp(pr.xv.slice(a, e).reduce((s: number, v: number, k: number) => s + v * M.V.b[a + k], 0)) }; });
  const peers = compsP.map((cp, k) => ({ cp, k, d: (stdSize(data.comps[k]) - stdSize(c)) ** 2 + (stdAge(data.comps[k]) - stdAge(c)) ** 2 + (cp.cat === p.cat ? 0 : 1) })).sort((a, b) => a.d - b.d).slice(0, 6)
    .map(({ cp, k }) => ({ name: cp.name, cat: cp.cat, tvl: cp.tvl, mcap: cp.mcap, mult: +(cp.mcap / Math.max(cp.tvl, 1e5)).toFixed(2), held: Math.round(Math.exp(M.yC[k] - M.V.loo[k]) * Math.max(cp.tvl, 1e5)), miss: +Math.exp(Math.abs(M.V.loo[k])).toFixed(2) }));
  const f = plan(p), ageD = p.age * 365;
  const flags = [p.tvl <= 0 ? 'no TVL recorded, valued at the $0.1M floor' : '', p.tvl > 0 && p.tvl < 1e7 ? 'thin TVL: a small deposit moves your share a lot' : '', ageD < 60 ? 'listed under 60 days ago' : '', !p.listed ? `no listing date reported; age set to the median ${medAge.toFixed(1)} years for the model` : '', Math.max(...all3) / Math.min(...all3) > 2 ? 'the three models disagree by more than 2x' : '', p.ch7 < ch7q05 ? 'TVL fell more than at 95% of protocols this week' : ''].filter(Boolean);
  return { p, c, pr, implied, alt, all3, contrib, peers, f, flags, ageD };
});
const ordH = [0, 1, 2, 3].map((h) => raws.map((_, i) => i).sort((a, b) => raws[b].pr.ifL * raws[b].pr.odds[h] - raws[a].pr.ifL * raws[a].pr.odds[h] || a - b));
const rkH = [0, 1, 2, 3].map((h) => { const r = Array(raws.length).fill(0); ordH[h].forEach((i, k) => (r[i] = k + 1)); return r; });
const rows = raws.map((x, i) => {
  const { p, pr, implied, alt, all3 } = x, e = (v: number) => Math.round(implied * Math.exp(v));
  return {
    ci: i, slug: p.slug, name: p.name, cat: p.cat, chains: p.chains, tvl: p.tvl, ch7: p.ch7, ageDays: Math.round(x.ageD), listed: p.listed ? new Date(p.listed * 1000).toISOString().slice(0, 10) : 'unknown',
    tier: watch.has(p.slug) ? 'watchlist' : p.tvl < 5e7 ? 'early' : 'main', multiple: +pr.mult.toFixed(4), ifLaunch: Math.round(pr.ifL), p0: +pr.F0.toFixed(4), oddsH: pr.odds.map((o: number) => +o.toPrecision(9)),
    odds: +pr.odds[HD].toPrecision(9), implied: Math.round(implied), implied_value_usd: Math.max(1, Math.round(implied)), farm_steps: x.f.steps.map((s: any) => `${s.t}: ${s.d} Cost: ${s.cn}. Time: ${s.tn}.`), p10: e(M.Q[0]), p25: e(M.Q[1]), p75: e(M.Q[2]), p90: e(M.Q[3]),
    rkH: [0, 1, 2, 3].map((h) => rkH[h][i]), rLo: [0, 1, 2, 3].map((h) => RM.q(bt.rk[h][i], 0.05)), rHi: [0, 1, 2, 3].map((h) => RM.q(bt.rk[h][i], 0.95)), est: [Math.round(RM.q(bt.est[i], 0.05)), Math.round(RM.q(bt.est[i], 0.95))],
    alt: { flat: Math.round(alt.flat), size: Math.round(alt.size) }, spread: +(Math.max(...all3) / Math.min(...all3)).toFixed(2), contrib: x.contrib, peers: x.peers, flags: x.flags, family: x.f.fam, familyLabel: LABEL[x.f.fam], gas: x.f.gas, steps: x.f.steps,
  };
}).sort((a, b) => b.implied - a.implied || a.slug.localeCompare(b.slug)).map((r, i) => ({ rank: i + 1, ...r }));

// ---- 6. Self-audit: the entry grades its own homework. ----
// Each check is a row in a data table: an id, a kind (invariant,
// statistical, or info), a name, a pass/fail flag, and a detail string
// that carries the measured figure. A check that fails stays in the
// table and is shown as failed; nothing is swept under the rug.
type AuditRow = { id: string; kind: string; name: string; pass: boolean; detail: string };

// How many protocols each ledger group holds.
const counts: Record<string, number> = {};
for (const row of ledger) counts[row.g] = (counts[row.g] ?? 0) + 1;

// True when a value, or every number nested inside it, is finite.
const allFinite = (v: any): boolean => typeof v === 'number' ? Number.isFinite(v) : Array.isArray(v) ? v.every(allFinite) : v && typeof v === 'object' ? Object.values(v).every(allFinite) : true;

// Re-fit using only the kept terms, the way the browser does, and
// measure the worst disagreement with the full fit.
const refit = RM.run(data, { fixed: { v: M.VS.kept, o: M.OS.kept }, light: true });
let worstRefitGap = 0;
for (let i = 0; i < candP.length; i++) {
  const c: any = data.cand[i];
  const full = M.price(c), lite = refit.price(c);
  const gap = Math.abs(full.ifL * full.odds[HD] - lite.ifL * lite.odds[HD]) / Math.max(1, full.ifL * full.odds[HD]);
  if (gap > worstRefitGap) worstRefitGap = gap;
}

// The default ticket, used to ask whether FARM stays selective.
const defaultTicket = { D: 'plan', share: 7, wk: 12, tbill: 0.04, hr: 25, elig: 1, gasX: 1, H: HD, rule: 'std', Q1: M.Q[1] };
const nFarm = rows.filter((r) => RM.econ(r, defaultTicket).v === 'FARM').length;
const agreeF = spearman(rows.map((r) => r.implied), rows.map((r) => r.alt.flat));
const agreeS = spearman(rows.map((r) => r.implied), rows.map((r) => r.alt.size));
const rankBand = RM.q(rows.map((r) => r.rHi[HD] - r.rLo[HD]), 0.5);
const wfMiss = RM.miss(M.V.wf), looMiss = RM.miss(M.V.loo);
// Clean subset, rule fixed before looking at errors: cap/TVL between its 10th and 90th
// percentile across the priced comps. The walk-forward errors cover the later-listed half
// of the comps (oldest first), so error i belongs to comp floor(n/2)+i. Shown next to the
// all-comps miss, never instead of it.
const cleanErr = M.V.wf.filter((_, i) => { const y = M.yC[Math.floor(compsP.length / 2) + i]; return y >= RM.q(M.yC, 0.1) && y <= RM.q(M.yC, 0.9); });
const flatRow = M.VS.rows[0];
const ageTerm = M.OS.rows.find((r: any) => r.term === 'age');
const ageBoot = bt.odds.find((c: any) => c.name === 'age');
const lastO = M.OS.rows.filter((r: any) => r.kept).at(-1);

// The checks themselves, as data. Each row gives the kind, the name, the
// pass condition, and the detail string with its measured number.
const checkRows: Array<[string, string, boolean, string]> = [
  ['invariant', 'Ledger partition', Object.values(counts).reduce((a, b) => a + b, 0) === ps.length && ledger.length === ps.length, `${ledger.length} of ${ps.length} protocols, each in exactly one group`],
  ['invariant', 'Each token is one comparable', new Set(compsP.map((p) => tkey(p))).size === compsP.length, `${compsP.length} priced comparables, each a distinct token (no two share a symbol or gecko id)`],
  ['invariant', 'Unique slugs', ps.length === new Set(ps.map((p) => p.slug)).size, 'no duplicate protocol ids'],
  ['invariant', 'Ranks in order', rows.every((r, i) => r.rank === i + 1 && (i === 0 || r.implied <= rows[i - 1].implied)), `ranks 1-${rows.length}, implied value never rises`],
  ['invariant', 'Implied = launch value x odds', rows.every((r) => Math.abs(r.ifLaunch * r.oddsH[HD] - r.implied) <= Math.max(2, r.implied * 1e-3)), 'recomputed for every row'],
  ['invariant', 'All figures finite', allFinite(rows) && allFinite(M.Q) && allFinite(bt.value) && allFinite(bt.odds), 'no NaN or Infinity in rows, range or coefficients'],
  ['invariant', 'Odds are probabilities and grow with the window', rows.every((r) => r.oddsH.every((o: number) => o >= 0 && o <= 1) && r.oddsH[0] <= r.oddsH[1] + 1e-9 && r.oddsH[1] <= r.oddsH[2] + 1e-9), '0-1 range, 1y <= 2y <= 3y (lifetime depends on age)'],
  ['invariant', 'Range is ordered', rows.every((r) => r.p10 <= r.p25 && r.p25 <= r.implied && r.implied <= r.p75 && r.p75 <= r.p90), 'P10 <= P25 <= implied <= P75 <= P90 on every row'],
  ['invariant', 'Rank band holds the rank (90%+ of rows)', rows.filter((r) => r.rLo[HD] <= r.rank && r.rHi[HD] >= r.rank).length >= rows.length * 0.9, 'the bootstrap rank band includes the point rank'],
  ['invariant', 'Watchlist covered', [...watch].every((s) => rows.some((r) => r.slug === s)), `${rows.filter((r) => watch.has(r.slug)).length} of ${watch.size} watchlist protocols are ranked`],
  ['invariant', 'Costed, timed plan on every row', rows.every((r) => r.steps.length === 10 && r.steps.every((s: any) => s.cn && s.tn)), `${rows.length} rows, 10 steps each with a cost and a time`],
  ['invariant', 'Browser refit reproduces main.ts', worstRefitGap < 1e-9, `re-fitting with the kept terms reproduces all ${rows.length} prices (max relative difference ${worstRefitGap.toExponential(1)})`],
  ['invariant', 'No token data leaks into pre-token features', candP.every((_, i) => !('mcap' in data.cand[i]) && !('tok' in data.cand[i])), 'candidate rows carry no market cap or token flag'],
  ['statistical', 'Value model beats the flat multiple (both tests)', looMiss < flatRow.a && wfMiss < flatRow.b, `leave-one-out x${looMiss.toFixed(2)} vs x${flatRow.a.toFixed(2)}; walk-forward x${wfMiss.toFixed(2)} vs x${flatRow.b.toFixed(2)}`],
  ['statistical', 'Odds model beats the base rate (both tests)', lastO.a < M.OS.rows[0].a && lastO.b < M.OS.rows[0].b, `Brier ten-fold ${lastO.a.toFixed(3)} vs ${M.OS.rows[0].a.toFixed(3)}; walk-forward ${lastO.b.toFixed(3)} vs ${M.OS.rows[0].b.toFixed(3)}`],
  ['statistical', 'Age raises token odds', !!ageBoot && ageBoot.est > 0 && (ageTerm?.sign ?? 1) >= 0.9, `age coefficient ${ageBoot?.est.toFixed(2)} +/- ${ageBoot?.se.toFixed(2)}; sign holds in ${((ageTerm?.sign ?? 1) * 100).toFixed(0)}% of refits`],
  ['statistical', 'Printed range is honest on unseen data', Math.abs(M.interval.cal.p50 - 0.5) <= 0.12 && M.interval.cal.p80 >= 0.7, `P25-P75 held ${(M.interval.cal.p50 * 100).toFixed(0)}% (stated 50%), P10-P90 held ${(M.interval.cal.p80 * 100).toFixed(0)}% (stated 80%) on the later half of walk-forward, n=${M.interval.n}`],
  ['statistical', 'Held-out odds rise with predicted odds', M.OH.bins.every((b: any, i: number, a: any[]) => i === 0 || b.act >= a[i - 1].act - 0.08), `held-out record by predicted-odds quintile: ${M.OH.bins.map((b: any) => (b.act * 100).toFixed(0) + '%').join(' / ')}; AUC ${M.OH.auc.toFixed(2)}`],
  ['statistical', 'Placebo: shuffled caps do not beat the flat multiple', M.placebo.valueLoo >= flatRow.a * 0.97, `shuffled-target leave-one-out miss x${M.placebo.valueLoo.toFixed(2)} vs flat x${flatRow.a.toFixed(2)}`],
  ['statistical', 'Placebo: shuffled labels do not beat the base rate', M.placebo.oddsCv >= M.OS.rows[0].a * 0.99, `shuffled-label Brier ${M.placebo.oddsCv.toFixed(3)} vs base rate ${M.OS.rows[0].a.toFixed(3)}`],
  ['statistical', 'Ranking is stable under refits', rankBand <= rows.length * 0.25, `median 90% rank band is ${rankBand} places wide across ${bt.B} refits`],
  ['statistical', 'Ranking agrees with simpler models', agreeF >= 0.5 && agreeS >= 0.5, `Spearman vs flat-multiple model ${agreeF.toFixed(2)}, vs size-only model ${agreeS.toFixed(2)}`],
  ['info', 'FARM is selective at the default ticket', nFarm <= rows.length * 0.35, `${nFarm} of ${rows.length} rows are FARM at the plan-size ticket (0.02% of TVL, $1K-$10K), 7% dropped, 12 weeks, lifetime window, Standard rule`],
];
const audit: AuditRow[] = checkRows.map(([kind, name, pass, detail], i) => ({ id: `A${i + 1}`, kind, name, pass: !!pass, detail }));

// Data quality: what the snapshot failed to report.
const dq = {
  noTvl: ps.filter((p) => p.tvl <= 0).length,
  noCategory: raw.filter((r) => !r.category).length,
  noChains: ps.filter((p) => !p.chains.length).length,
  noListedDate: noListed,
  duplicateSlugs: ps.length - new Set(ps.map((p) => p.slug)).size,
  tokenNoUsableCap: ps.filter((p) => p.tok && !(p.mcap > 0)).length,
  pricedComps: compsP.length,
  revenueUsed: M.revOK,
};
const sha = createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex');
const shaM = createHash('sha256').update(readFileSync(join(import.meta.dirname, 'dashboard/model.js'))).digest('hex');
const edges = [0, 1, 2, 3, 5, 1e9];
const recordByAge = edges.slice(0, -1).map((lo, i) => {
  const sub = poolP.filter((p) => p.age >= lo && p.age < edges[i + 1]);
  return { lo, hi: edges[i + 1] > 1e8 ? null : edges[i + 1], n: sub.length, tok: sub.filter((p) => p.tok).length };
});
const enc = (d: any, k: string) => [d.tvl, d.ch7, d.age, d.cat, d.nch, d.rev, d[k]];
const board = {
  meta: {
    asOf: asOfStr, model: 'radar-5', Amax: M.Amax, recordByAge, nTotal: ps.length, counts, sha, shaModel: shaM, baseRate: M.baseRate, nComps: compsP.length, nPool: poolP.length, dq, audit, rankBand, totalImplied: rows.reduce((a, r) => a + r.implied, 0),
    watch: { total: watch.size, ranked: rows.filter((r) => watch.has(r.slug)).length },
    value: { rows: M.VS.rows, kept: M.VS.kept, nTerms: M.VS.rows.length - 1, missLoo: looMiss, missWf: wfMiss, flatLoo: flatRow.a, flatWf: flatRow.b, cleanWf: RM.miss(cleanErr), cleanN: cleanErr.length, wfN: M.V.wf.length },
    odds: { rows: M.OS.rows, kept: M.OS.kept, nTerms: M.OS.rows.length - 1, baseCv: M.OS.rows[0].a, baseWf: M.OS.rows[0].b, brierCv: M.OS.base[0], brierWf: M.OS.base[1] },
    interval: { quantiles: M.Q, raw: M.Q0, ...M.interval }, oddsHeldOut: M.OH, placebo: M.placebo, boot: { B: bt.B, value: bt.value, odds: bt.odds }, spearman: { flat: agreeF, size: agreeS },
    assume: { gas: GAS, tbill: TBILL, ch7q05, medianAgeYears: +medAge.toFixed(2), defaults: { D: 'plan', share: 7, wk: 12, tbill: 0.04, hr: 25, elig: 1, gasX: 1, H: HD, rule: 'std' }, note: `Gas per transaction, the T-bill rate and the drop share are assumptions, not snapshot data. Calibrated on the 2026-11-14 snapshot: the ticket is a plan size (0.02% of TVL, $1K-$10K), the drop share is 7% of the token value, the T-bill stays 4% and gas stays the per-chain table, so FARM is ${nFarm} of ${rows.length} rows at the defaults. There is no off-list rule: the snapshot has no parent table and no untokened protocol's name or slug matches a tokened protocol's, so no row is discounted as a family child. Protocols with no listing date use the median dated age for the model and show the date as unknown.` },
  },
  train: { cats: M.cats, comps: data.comps.map((d: any) => enc(d, 'mcap')), pool: data.pool.map((d: any) => enc(d, 'tok')), cand: data.cand.map((d: any) => [d.tvl, d.ch7, d.age, d.cat, d.nch, d.rev]), keptV: M.VS.kept, keptO: M.OS.kept },
  tokens: compsP.map((p, k) => ({ slug: p.slug, name: p.name, cat: p.cat, tvl: p.tvl, mcap: p.mcap, mult: +(p.mcap / Math.max(p.tvl, 1e5)).toFixed(3), held: Math.round(Math.exp(M.yC[k] - M.V.loo[k]) * Math.max(p.tvl, 1e5)), miss: +Math.exp(Math.abs(M.V.loo[k])).toFixed(3) })),
  rows, ledger,
};
// ---- 7. Output: the gate's shape, the page's data, the dossier (written last). ----
const here = fileURLToPath(new URL('.', import.meta.url));
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'board.json'), JSON.stringify(board));
writeFileSync(join(OUT, 'data.js'), `window.RADAR=${JSON.stringify(board)};`);
/** Copy one directory's regular files into `to`, skipping dotfiles and a stale data.js. */
const copyFiles = (from: string, to: string): string[] => {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const out: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.') || name === 'data.js') continue;
    const p = join(from, name);
    if (!statSync(p).isFile()) continue;
    copyFileSync(p, join(to, name));
    out.push(name);
  }
  return out;
};
copyFiles(join(here, 'dashboard'), join(OUT, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(OUT, 'screenshots'));
if (shots.length < 3) { process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`); process.exit(1); }
for (const name of shots) if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) { process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`); process.exit(1); }
// Gate-shape check before the dossier: every row the gate reads must pass.
for (const r of rows) {
  if (!r.slug || !r.name || !Number.isInteger(r.rank) || r.rank < 1 || !Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14 || !Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12 || r.farm_steps.some((s: string) => s.trim().length < 20 || s.trim().length > 600)) {
    process.stderr.write(`token radar: row ${r.slug} fails the gate shape\n`); process.exit(1);
  }
}
writeFileSync(join(OUT, 'dossier.json'), buildDossier(OUT, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));
console.log(`ranked ${rows.length} of ${ps.length} | value miss wf x${wfMiss.toFixed(2)} vs flat x${flatRow.b.toFixed(2)} | brier wf ${M.OS.base[1].toFixed(3)} vs base ${M.OS.rows[0].b.toFixed(3)} | kept ${M.VS.kept}/${M.OS.kept} | audit ${audit.filter((a) => a.pass).length}/${audit.length} | farm ${nFarm}`);
for (const a of audit.filter((x) => !x.pass)) console.log('FAIL', a.name, a.detail);
