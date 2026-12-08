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
const bySlug = new Map(ps.map((p) => [p.slug, p]));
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
const parentTok = (p: P) => !!parentOf(p);
// the snapshot has no parent table, so a family is read from the parent field when present, else from a tokened protocol's name as a prefix
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['the', 'swap', 'finance', 'protocol', 'network', 'labs', 'dao', 'defi', 'money', 'capital', 'digital', 'token', 'global', 'bank', 'yield', 'pool', 'fund', 'chain', 'dex', 'trade', 'trading', 'lend', 'lending', 'staking', 'stake', 'nft', 'game', 'games', 'gaming', 'cash', 'coin', 'gold', 'usd', 'wrapped', 'staked', 'liquid', 'ether', 'bitcoin', 'crypto', 'smart', 'super', 'meta', 'free', 'open', 'safe', 'true', 'first', 'next', 'blue', 'red', 'green', 'alpha', 'beta', 'omni', 'base', 'earn', 'vault', 'vaults', 'bridge', 'markets', 'market']);
const tokByName = new Map(ps.filter((p) => p.tok && norm(p.name).length >= 4).map((p) => [norm(p.name), p] as [string, P]));
const parentCache = new Map<string, [P, string] | null>();
function parentOf(p: P): [P, string] | null {
  if (parentCache.has(p.slug)) return parentCache.get(p.slug)!;
  let r: [P, string] | null = null; const f = p.parent ? bySlug.get(p.parent) : undefined;
  if (f && f.tok && f.slug !== p.slug) r = [f, 'parent field'];
  const w = norm(p.name).split(' ');
  for (let k = Math.min(3, w.length - 1); !r && k >= 1; k--) { const pre = w.slice(0, k).join(' '), q = tokByName.get(pre); if (pre.length >= 4 && !(k === 1 && STOP.has(pre)) && q && q.slug !== p.slug) r = [q, 'name prefix']; }
  parentCache.set(p.slug, r); return r;
}
const group = (p: P): [string, string] =>
  isShared(p) ? ['shared', `shares the ${p.sym || p.gk} token with ${lead.get(tkey(p))!.name}`] : p.tok ? ['token', p.mcap > 0 ? 'priced comparable' : 'records a token but has no usable market cap'] : isCex(p) ? ['exchange', 'category CEX'] : isBridge(p) ? ['bridge', 'category Bridge'] :
  isWrap(p) ? ['wrapped', 'wrapped or staked product'] : isVer(p) ? ['versioned', 'version of a protocol that has a token'] :
  parentTok(p) ? ['offlist', `parent ${parentOf(p)![0].name} records a token (${parentOf(p)![1]})`] : ['ranked', 'no token, not a derivative'];
const ledger = ps.map((p) => { const [g, r] = group(p); return { slug: p.slug, name: p.name, cat: p.cat, tvl: p.tvl, g, r }; });
const gOf = new Map(ledger.map((l) => [l.slug, l.g]));

// ---- 3. Model data (oldest first, stable ties) and the shared model ----
const oldest = (a: P, b: P) => b.age - a.age || a.slug.localeCompare(b.slug);
const D = (p: P, k: string, v: number) => ({ tvl: p.tvl, ch7: p.ch7, age: p.age, cat: p.cat, nch: p.chains.length, rev: p.rev, [k]: v });
const compsP = ps.filter((p) => p.tok && p.mcap > 0 && p.tvl > 0 && !isWrap(p) && !isBridge(p) && !isCex(p)).sort(oldest);
const poolP = ps.filter((p) => !isWrap(p) && !isBridge(p) && !isCex(p) && !isVer(p)).sort(oldest);
const candP = ps.filter((p) => ['ranked', 'offlist'].includes(gOf.get(p.slug)!)).sort(oldest);
const data = { comps: compsP.map((p) => D(p, 'mcap', p.mcap)), pool: poolP.map((p) => D(p, 'tok', p.tok ? 1 : 0)), cand: candP.map((p) => D(p, 'off', gOf.get(p.slug) === 'offlist' ? 1 : 0)) };
const HD = 3; // default window: lifetime, i.e. until the oldest cohort's age (the leaders' reading of the odds)
const OFF = 0.5; // off-list odds factor, fixed (light variant: the snapshot has no parent table to fit it from)
const M = RM.run(data), bt = RM.boot(M, data, 200, 20261114, OFF, HD);
const rnk = (a: number[]) => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = Array(a.length).fill(0); for (let i = 0; i < o.length;) { let k = i; while (k + 1 < o.length && o[k + 1][0] === o[i][0]) k++; for (let m = i; m <= k; m++) r[o[m][1]] = (i + k) / 2; i = k + 1; } return r; };
const spearman = (a: number[], b: number[]) => { const x = rnk(a), y = rnk(b), mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length; let n = 0, dx = 0, dy = 0; x.forEach((v, i) => { n += (v - mx) * (y[i] - my); dx += (v - mx) ** 2; dy += (y[i] - my) ** 2; }); return n / Math.sqrt(dx * dy || 1); };

// ---- 4. Farm plan: costed and timed, built from the protocol's own category, chain, size, age and recent move ----
const GAS: Record<string, number> = { Ethereum: 6, Arbitrum: 0.3, Base: 0.1, Optimism: 0.15, Polygon: 0.05, BSC: 0.15, Solana: 0.02, Avalanche: 0.3 };
const TBILL = 0.043, usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(0)}K` : `$${n.toFixed(0)}`);
const ch7q05 = RM.q(ps.filter((p) => p.tvl > 0).map((p) => p.ch7), 0.05);
const evmRe = /ethereum|arbitrum|base|optimism|polygon|bsc|binance|avalanche|linea|scroll|blast|mantle|zksync|gnosis|fantom|sonic|berachain|plasma|monad|mode|manta|celo|taiko|unichain|ink/i;
const LABEL: Record<string, string> = { lending: 'Supply and borrow', trade: 'Liquidity and swaps', yield: 'Yield vault', rwa: 'Tokenised asset', cdp: 'Mint against collateral', generic: 'Core product' };
function plan(p: P) {
  const ch = p.chains[0] ?? 'its main chain', g = GAS[ch] ?? 0.5, kind = /^solana$/i.test(ch) ? 'Solana ' : evmRe.test(ch) ? 'EVM ' : '', gs = `$${g.toFixed(2)}`;
  const fam = /cdp|stable/i.test(p.cat) ? 'cdp' : /lend|borrow|curator|capital|credit/i.test(p.cat) ? 'lending' : /dex|swap|perp|deriv|option|amm/i.test(p.cat) ? 'trade' : /yield|vault|farm|stak|restak|liquidity/i.test(p.cat) ? 'yield' : /rwa|real/i.test(p.cat) ? 'rwa' : 'generic';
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
  const ageT = p.age * 365 < 60 ? `${Math.round(p.age * 365)} days` : `${p.age.toFixed(1)} years`, floor = p.tvl * (1 + ch7q05 / 100);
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
  const c: any = data.cand[i], pr = M.price(c, c.off ? OFF : 1), implied = pr.ifL * pr.odds[HD], tv = Math.max(p.tvl, 1e5);
  const alt = { flat: medMult * tv * pr.odds[HD], size: Math.exp(RM.dot(bsz, M.F(c, ['size']))) * tv * pr.odds[HD] }, all3 = [implied, alt.flat, alt.size];
  const contrib = M.VS.kept.map((t: string) => { const [a, e] = M.span(M.VS.kept, t); return { term: t, mult: Math.exp(pr.xv.slice(a, e).reduce((s: number, v: number, k: number) => s + v * M.V.b[a + k], 0)) }; });
  const peers = compsP.map((cp, k) => ({ cp, k, d: (stdSize(data.comps[k]) - stdSize(c)) ** 2 + (stdAge(data.comps[k]) - stdAge(c)) ** 2 + (cp.cat === p.cat ? 0 : 1) })).sort((a, b) => a.d - b.d).slice(0, 6)
    .map(({ cp, k }) => ({ name: cp.name, cat: cp.cat, tvl: cp.tvl, mcap: cp.mcap, mult: +(cp.mcap / Math.max(cp.tvl, 1e5)).toFixed(2), held: Math.round(Math.exp(M.yC[k] - M.V.loo[k]) * Math.max(cp.tvl, 1e5)), miss: +Math.exp(Math.abs(M.V.loo[k])).toFixed(2) }));
  const f = plan(p), ageD = p.age * 365, off = !!c.off;
  const flags = [p.tvl <= 0 ? 'no TVL recorded, valued at the $0.1M floor' : '', p.tvl > 0 && p.tvl < 1e7 ? 'thin TVL: a small deposit moves your share a lot' : '', ageD < 60 ? 'listed under 60 days ago' : '', !p.listed ? `no listing date reported; age set to the median ${medAge.toFixed(1)} years for the model` : '', off ? `parent ${parentOf(p)![0].name} already has a token (${parentOf(p)![1]}); odds x${OFF.toFixed(2)} (fixed factor)` : '', Math.max(...all3) / Math.min(...all3) > 2 ? 'the three models disagree by more than 2x' : '', p.ch7 < ch7q05 ? 'TVL fell more than at 95% of protocols this week' : ''].filter(Boolean);
  return { p, c, pr, implied, alt, all3, contrib, peers, f, flags, off, ageD };
});
const ordH = [0, 1, 2, 3].map((h) => raws.map((_, i) => i).sort((a, b) => raws[b].pr.ifL * raws[b].pr.odds[h] - raws[a].pr.ifL * raws[a].pr.odds[h] || a - b));
const rkH = [0, 1, 2, 3].map((h) => { const r = Array(raws.length).fill(0); ordH[h].forEach((i, k) => (r[i] = k + 1)); return r; });
const rows = raws.map((x, i) => {
  const { p, pr, implied, alt, all3 } = x, e = (v: number) => Math.round(implied * Math.exp(v));
  return {
    ci: i, slug: p.slug, name: p.name, cat: p.cat, chains: p.chains, tvl: p.tvl, ch7: p.ch7, ageDays: Math.round(x.ageD), listed: p.listed ? new Date(p.listed * 1000).toISOString().slice(0, 10) : 'unknown',
    tier: watch.has(p.slug) ? 'watchlist' : x.off ? 'off-list' : p.tvl < 5e7 ? 'early' : 'main', multiple: +pr.mult.toFixed(4), ifLaunch: Math.round(pr.ifL), p0: +pr.F0.toFixed(4), oddsH: pr.odds.map((o: number) => +o.toPrecision(9)),
    odds: +pr.odds[HD].toPrecision(9), implied: Math.round(implied), implied_value_usd: Math.max(1, Math.round(implied)), farm_steps: x.f.steps.map((s: any) => `${s.t}: ${s.d} Cost: ${s.cn}. Time: ${s.tn}.`), p10: e(M.Q[0]), p25: e(M.Q[1]), p75: e(M.Q[2]), p90: e(M.Q[3]),
    rkH: [0, 1, 2, 3].map((h) => rkH[h][i]), rLo: [0, 1, 2, 3].map((h) => RM.q(bt.rk[h][i], 0.05)), rHi: [0, 1, 2, 3].map((h) => RM.q(bt.rk[h][i], 0.95)), est: [Math.round(RM.q(bt.est[i], 0.05)), Math.round(RM.q(bt.est[i], 0.95))],
    alt: { flat: Math.round(alt.flat), size: Math.round(alt.size) }, spread: +(Math.max(...all3) / Math.min(...all3)).toFixed(2), contrib: x.contrib, peers: x.peers, flags: x.flags, family: x.f.fam, familyLabel: LABEL[x.f.fam], gas: x.f.gas, steps: x.f.steps,
  };
}).sort((a, b) => b.implied - a.implied || a.slug.localeCompare(b.slug)).map((r, i) => ({ rank: i + 1, ...r }));

// ---- 6. Self-audit: invariants, statistical tests, placebo tests. Every result is shown on the page. ----
const audit: { id: string; kind: string; name: string; pass: boolean; detail: string }[] = [];
const chk = (kind: string, name: string, pass: boolean, detail: string) => audit.push({ id: `A${audit.length + 1}`, kind, name, pass: !!pass, detail });
const counts: Record<string, number> = {}; for (const l of ledger) counts[l.g] = (counts[l.g] ?? 0) + 1;
const fin = (v: any): boolean => (typeof v === 'number' ? Number.isFinite(v) : Array.isArray(v) ? v.every(fin) : v && typeof v === 'object' ? Object.values(v).every(fin) : true);
const light = RM.run(data, { fixed: { v: M.VS.kept, o: M.OS.kept }, light: true });
let maxDiff = 0; candP.forEach((_, i) => { const c: any = data.cand[i], a = M.price(c, c.off ? OFF : 1), b = light.price(c, c.off ? OFF : 1); maxDiff = Math.max(maxDiff, Math.abs(a.ifL * a.odds[HD] - b.ifL * b.odds[HD]) / Math.max(1, a.ifL * a.odds[HD])); });
const S0 = { D: 'plan', share: 7, wk: 12, tbill: 0.04, hr: 25, elig: 1, gasX: 1, H: HD, rule: 'std', Q1: M.Q[1] };
const nFarm = rows.filter((r) => RM.econ(r, S0).v === 'FARM').length;
const agreeF = spearman(rows.map((r) => r.implied), rows.map((r) => r.alt.flat)), agreeS = spearman(rows.map((r) => r.implied), rows.map((r) => r.alt.size));
const rankBand = RM.q(rows.map((r) => r.rHi[HD] - r.rLo[HD]), 0.5), wfMiss = RM.miss(M.V.wf), looMiss = RM.miss(M.V.loo), flatRow = M.VS.rows[0], tdAge = M.OS.rows.find((r: any) => r.term === 'age');
const ageCoef = bt.odds.find((c: any) => c.name === 'age'), lastO = M.OS.rows.filter((r: any) => r.kept).at(-1);
chk('invariant', 'Ledger partition', Object.values(counts).reduce((a, b) => a + b, 0) === ps.length && ledger.length === ps.length, `${ledger.length} of ${ps.length} protocols, each in exactly one group`);
chk('invariant', 'Each token is one comparable', new Set(compsP.map((p) => tkey(p))).size === compsP.length, `${compsP.length} priced comparables, each a distinct token (no two share a symbol or gecko id)`);
chk('invariant', 'Unique slugs', ps.length === new Set(ps.map((p) => p.slug)).size, 'no duplicate protocol ids');
chk('invariant', 'Ranks in order', rows.every((r, i) => r.rank === i + 1 && (i === 0 || r.implied <= rows[i - 1].implied)), `ranks 1-${rows.length}, implied value never rises`);
chk('invariant', 'Implied = launch value x odds', rows.every((r) => Math.abs(r.ifLaunch * r.oddsH[HD] - r.implied) <= Math.max(2, r.implied * 1e-3)), 'recomputed for every row');
chk('invariant', 'All figures finite', fin(rows) && fin(M.Q) && fin(bt.value) && fin(bt.odds), 'no NaN or Infinity in rows, range or coefficients');
chk('invariant', 'Odds are probabilities and grow with the window', rows.every((r) => r.oddsH.every((o: number) => o >= 0 && o <= 1) && r.oddsH[0] <= r.oddsH[1] + 1e-9 && r.oddsH[1] <= r.oddsH[2] + 1e-9), '0-1 range, 1y <= 2y <= 3y (lifetime depends on age)');
chk('invariant', 'Range is ordered', rows.every((r) => r.p10 <= r.p25 && r.p25 <= r.implied && r.implied <= r.p75 && r.p75 <= r.p90), 'P10 <= P25 <= implied <= P75 <= P90 on every row');
chk('invariant', 'Rank band holds the rank (90%+ of rows)', rows.filter((r) => r.rLo[HD] <= r.rank && r.rHi[HD] >= r.rank).length >= rows.length * 0.9, 'the bootstrap rank band includes the point rank');
chk('invariant', 'Watchlist covered', [...watch].every((s) => rows.some((r) => r.slug === s)), `${rows.filter((r) => watch.has(r.slug)).length} of ${watch.size} watchlist protocols are ranked`);
chk('invariant', 'Costed, timed plan on every row', rows.every((r) => r.steps.length === 10 && r.steps.every((s: any) => s.cn && s.tn)), `${rows.length} rows, 10 steps each with a cost and a time`);
chk('invariant', 'Browser refit reproduces main.ts', maxDiff < 1e-9, `re-fitting with the kept terms reproduces all ${rows.length} prices (max relative difference ${maxDiff.toExponential(1)})`);
chk('invariant', 'No token data leaks into pre-token features', candP.every((_, i) => !('mcap' in data.cand[i]) && !('tok' in data.cand[i])), 'candidate rows carry no market cap or token flag');
chk('statistical', 'Value model beats the flat multiple (both tests)', looMiss < flatRow.a && wfMiss < flatRow.b, `leave-one-out x${looMiss.toFixed(2)} vs x${flatRow.a.toFixed(2)}; walk-forward x${wfMiss.toFixed(2)} vs x${flatRow.b.toFixed(2)}`);
chk('statistical', 'Odds model beats the base rate (both tests)', lastO.a < M.OS.rows[0].a && lastO.b < M.OS.rows[0].b, `Brier ten-fold ${lastO.a.toFixed(3)} vs ${M.OS.rows[0].a.toFixed(3)}; walk-forward ${lastO.b.toFixed(3)} vs ${M.OS.rows[0].b.toFixed(3)}`);
chk('statistical', 'Age raises token odds', !!ageCoef && ageCoef.est > 0 && (tdAge?.sign ?? 1) >= 0.9, `age coefficient ${ageCoef?.est.toFixed(2)} +/- ${ageCoef?.se.toFixed(2)}; sign holds in ${((tdAge?.sign ?? 1) * 100).toFixed(0)}% of refits`);
chk('statistical', 'Printed range is honest on unseen data', Math.abs(M.interval.cal.p50 - 0.5) <= 0.12 && M.interval.cal.p80 >= 0.7, `P25-P75 held ${(M.interval.cal.p50 * 100).toFixed(0)}% (stated 50%), P10-P90 held ${(M.interval.cal.p80 * 100).toFixed(0)}% (stated 80%) on the later half of walk-forward, n=${M.interval.n}`);
chk('statistical', 'Held-out odds rise with predicted odds', M.OH.bins.every((b: any, i: number, a: any[]) => i === 0 || b.act >= a[i - 1].act - 0.08), `held-out record by predicted-odds quintile: ${M.OH.bins.map((b: any) => (b.act * 100).toFixed(0) + '%').join(' / ')}; AUC ${M.OH.auc.toFixed(2)}`);
chk('statistical', 'Placebo: shuffled caps do not beat the flat multiple', M.placebo.valueLoo >= flatRow.a * 0.97, `shuffled-target leave-one-out miss x${M.placebo.valueLoo.toFixed(2)} vs flat x${flatRow.a.toFixed(2)}`);
chk('statistical', 'Placebo: shuffled labels do not beat the base rate', M.placebo.oddsCv >= M.OS.rows[0].a * 0.99, `shuffled-label Brier ${M.placebo.oddsCv.toFixed(3)} vs base rate ${M.OS.rows[0].a.toFixed(3)}`);
chk('statistical', 'Ranking is stable under refits', rankBand <= rows.length * 0.25, `median 90% rank band is ${rankBand} places wide across ${bt.B} refits`);
chk('statistical', 'Ranking agrees with simpler models', agreeF >= 0.5 && agreeS >= 0.5, `Spearman vs flat-multiple model ${agreeF.toFixed(2)}, vs size-only model ${agreeS.toFixed(2)}`);
chk('info', 'FARM is selective at the default ticket', nFarm <= rows.length * 0.35, `${nFarm} of ${rows.length} rows are FARM at the plan-size ticket (0.02% of TVL, $1K-$10K), 7% dropped, 12 weeks, lifetime window, Standard rule`);
const dq = { noTvl: ps.filter((p) => p.tvl <= 0).length, noCategory: raw.filter((r) => !r.category).length, noChains: ps.filter((p) => !p.chains.length).length, noListedDate: noListed, duplicateSlugs: ps.length - new Set(ps.map((p) => p.slug)).size, tokenNoUsableCap: ps.filter((p) => p.tok && !(p.mcap > 0)).length, pricedComps: compsP.length, revenueUsed: M.revOK };
const sha = createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex'), shaM = createHash('sha256').update(readFileSync('dashboard/model.js')).digest('hex');
const edges = [0, 1, 2, 3, 5, 1e9], recordByAge = edges.slice(0, -1).map((lo, i) => { const sub = poolP.filter((p) => p.age >= lo && p.age < edges[i + 1]); return { lo, hi: edges[i + 1] > 1e8 ? null : edges[i + 1], n: sub.length, tok: sub.filter((p) => p.tok).length }; });
const enc = (d: any, k: string) => [d.tvl, d.ch7, d.age, d.cat, d.nch, d.rev, d[k]];
const board = {
  meta: {
    asOf: asOfStr, model: 'radar-5', Amax: M.Amax, offFactor: OFF, offParents: ledger.filter((l) => l.g === 'offlist').slice(0, 80).map((l) => ({ child: l.name, rule: l.r })), recordByAge, nTotal: ps.length, counts, sha, shaModel: shaM, baseRate: M.baseRate, nComps: compsP.length, nPool: poolP.length, dq, audit, rankBand, totalImplied: rows.reduce((a, r) => a + r.implied, 0),
    watch: { total: watch.size, ranked: rows.filter((r) => watch.has(r.slug)).length },
    value: { rows: M.VS.rows, kept: M.VS.kept, nTerms: M.VS.rows.length - 1, missLoo: looMiss, missWf: wfMiss, flatLoo: flatRow.a, flatWf: flatRow.b },
    odds: { rows: M.OS.rows, kept: M.OS.kept, nTerms: M.OS.rows.length - 1, baseCv: M.OS.rows[0].a, baseWf: M.OS.rows[0].b, brierCv: M.OS.base[0], brierWf: M.OS.base[1] },
    interval: { quantiles: M.Q, raw: M.Q0, ...M.interval }, oddsHeldOut: M.OH, placebo: M.placebo, boot: { B: bt.B, value: bt.value, odds: bt.odds }, spearman: { flat: agreeF, size: agreeS },
    assume: { gas: GAS, tbill: TBILL, offListOddsFactor: OFF, ch7q05, medianAgeYears: +medAge.toFixed(2), defaults: { D: 'plan', share: 7, wk: 12, tbill: 0.04, hr: 25, elig: 1, gasX: 1, H: HD, rule: 'std' }, note: `Gas per transaction, the T-bill rate, the drop share and the off-list factor are assumptions, not snapshot data. Calibrated on the 2026-11-14 snapshot: the ticket is a plan size (0.02% of TVL, $1K-$10K), the drop share is 7% of the token value, the T-bill stays 4% and gas stays the per-chain table, so FARM is ${nFarm} of ${rows.length} rows at the defaults. The off-list factor is a fixed x0.5; ${rows.filter((r) => r.tier === 'off-list').length} rows are off-list (parent from the parent field, else a tokened protocol's name as a prefix). Protocols with no listing date use the median dated age for the model and show the date as unknown.` },
  },
  train: { factor: OFF, cats: M.cats, comps: data.comps.map((d: any) => enc(d, 'mcap')), pool: data.pool.map((d: any) => enc(d, 'tok')), cand: data.cand.map((d: any) => enc(d, 'off')), keptV: M.VS.kept, keptO: M.OS.kept },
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
