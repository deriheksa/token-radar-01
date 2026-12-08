// One model file: main.ts (Node) and the dashboard (browser) both run THIS code, so the page can refit and re-price every row.
(function (root, factory) { const api = factory(); if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RadarModel = api; })(typeof self !== 'undefined' ? self : globalThis, function () {
  const ORDER = ['size', 'rev', 'age', 'growth', 'chains', 'catshare', 'cat'], LAM = { size: 1, rev: 2, age: 1, growth: 4, chains: 2, catshare: 1, cat: 8 };
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
  const sig = (z) => 1 / (1 + Math.exp(-z));
  const sd = (a) => { const m = a.reduce((t, v) => t + v, 0) / a.length; return Math.sqrt(a.reduce((t, v) => t + (v - m) ** 2, 0) / (a.length - 1)); };
  const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  function inv(A) {
    const n = A.length, M = A.map((r, i) => [...r, ...Array.from({ length: n }, (_, k) => (k === i ? 1 : 0))]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]]; const d = M[c][c] || 1e-12; for (let k = 0; k < 2 * n; k++) M[c][k] /= d;
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; if (f) for (let k = 0; k < 2 * n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r) => r.slice(n));
  }
  function xtx(X, lam, w) {
    const k = X[0].length, A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => (i === j ? lam[i] : 0)));
    X.forEach((x, r) => { const wr = w ? w[r] : 1; for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) A[i][j] += wr * x[i] * x[j]; });
    return A;
  }
  function ridge(X, y, lam) {
    const Ai = inv(xtx(X, lam)), k = X[0].length, Xy = Array(k).fill(0);
    X.forEach((x, r) => { for (let i = 0; i < k; i++) Xy[i] += x[i] * y[r]; });
    return { b: Ai.map((row) => dot(row, Xy)), Ai };
  }
  function logit(X, y, lam) {
    const k = X[0].length; let b = Array(k).fill(0);
    for (let t = 0; t < 30; t++) {
      const p = X.map((x) => sig(dot(b, x))), w = p.map((v) => Math.max(v * (1 - v), 1e-4)), g = Array(k).fill(0);
      X.forEach((x, r) => { for (let i = 0; i < k; i++) g[i] += x[i] * (y[r] - p[r]); });
      for (let i = 0; i < k; i++) g[i] -= lam[i] * b[i];
      const d = inv(xtx(X, lam, w)).map((row) => dot(row, g)); b = b.map((v, i) => v + d[i]);
    }
    return b;
  }
  const shuf = (arr, seed) => { const a = [...arr], r = rng(seed); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const miss = (r) => Math.exp(q(r.map(Math.abs), 0.5));

  // data = { comps (priced tokens, oldest first), pool (everyone a token could come from, oldest first), cand (rows to rank) }
  // each item: { tvl, ch7, age (years), cat, nch, rev, mcap | tok | off }
  function run(data, o = {}) {
    const { comps, pool } = data, SB = o.signB ?? 100, cc = {};
    for (const p of comps) cc[p.cat] = (cc[p.cat] || 0) + 1;
    const cats = Object.keys(cc).filter((c) => cc[c] >= 6).sort();
    const CS = {}, CN = {}; for (const p of pool) { CS[p.cat] = (CS[p.cat] || 0) + p.tok; CN[p.cat] = (CN[p.cat] || 0) + 1; }
    const base0 = pool.reduce((a, p) => a + p.tok, 0) / pool.length, Amax = Math.max(...pool.map((p) => p.age));
    // shrunk share of the category's peers that record a token, leaving the protocol itself out
    const csh = (p) => { const s = ((CS[p.cat] || 0) - (p.tok || 0) + 8 * base0) / ((CN[p.cat] || 0) - 1 + 8), c = Math.min(0.98, Math.max(0.02, s)); return Math.log(c / (1 - c)); };
    const F = (p, terms, dA = 0) => {
      const x = [1];
      for (const t of ORDER) if (terms.includes(t)) {
        if (t === 'size') x.push(Math.log(Math.max(p.tvl, 1e5) / 1e7));
        if (t === 'rev') x.push(Math.log(1 + p.rev / 1e5));
        if (t === 'age') x.push(Math.log(1 + Math.max(0, p.age + dA)));
        if (t === 'growth') x.push(Math.max(-30, Math.min(30, p.ch7)) / 10);
        if (t === 'chains') x.push(Math.log(1 + p.nch));
        if (t === 'catshare') x.push(csh(p));
        if (t === 'cat') for (const c of cats) x.push(p.cat === c ? 1 : 0);
      }
      return x;
    };
    const lamVec = (terms) => [0, ...ORDER.filter((t) => terms.includes(t)).flatMap((t) => (t === 'cat' ? cats.map(() => LAM.cat) : [LAM[t]]))];
    const span = (terms, t) => { let s = 1; for (const u of ORDER) { if (!terms.includes(u)) continue; const w = u === 'cat' ? cats.length : 1; if (u === t) return [s, s + w]; s += w; } return [0, 0]; };
    const names = (terms) => ['intercept', ...ORDER.filter((t) => terms.includes(t)).flatMap((t) => (t === 'cat' ? cats.map((c) => 'category: ' + c) : [t]))];
    const yv = (p) => Math.log(p.mcap / Math.max(p.tvl, 1e5)), yC = comps.map(yv), yP = pool.map((p) => (p.tok ? 1 : 0));
    const revOK = comps.filter((p) => p.rev > 0).length >= 0.6 * comps.length;

    const evalValue = (terms, y = yC) => {
      const X = comps.map((p) => F(p, terms)), lam = lamVec(terms), n = comps.length, { b, Ai } = ridge(X, y, lam);
      const loo = X.map((x, i) => (y[i] - dot(b, x)) / (1 - dot(x, Ai.map((r) => dot(r, x)))));
      const wf = []; for (let s = Math.floor(n * 0.5); s < n; s += 10) { const m = ridge(X.slice(0, s), y.slice(0, s), lam); for (let i = s; i < Math.min(n, s + 10); i++) wf.push(y[i] - dot(m.b, X[i])); }
      return { loo, wf, b };
    };
    const evalOdds = (terms, y = yP) => {
      const X = pool.map((p) => F(p, terms)), lam = lamVec(terms), n = pool.length; let se = 0;
      for (let f = 0; f < 10; f++) {
        const tr = [], te = []; for (let i = 0; i < n; i++) (i % 10 === f ? te : tr).push(i);
        const b = logit(tr.map((i) => X[i]), tr.map((i) => y[i]), lam); for (const i of te) se += (sig(dot(b, X[i])) - y[i]) ** 2;
      }
      const s = Math.floor(n * 0.6), b = logit(X.slice(0, s), y.slice(0, s), lam); let w = 0;
      for (let i = s; i < n; i++) w += (sig(dot(b, X[i])) - y[i]) ** 2;
      return [se / n, w / (n - s)];
    };
    // how often the sign of a term's coefficient survives a bootstrap refit (single-column terms only)
    const signRate = (kind, terms, t) => {
      const [a, e] = span(terms, t); if (e - a !== 1) return 1;
      const D = kind === 'v' ? comps : pool, y = kind === 'v' ? yC : yP, X = D.map((p) => F(p, terms)), lam = lamVec(terms), fit = (x, yy) => (kind === 'v' ? ridge(x, yy, lam).b : logit(x, yy, lam));
      const full = fit(X, y)[a], rnd = rng(7 + terms.length); let k = 0;
      for (let b = 0; b < SB; b++) { const ix = Array.from({ length: X.length }, () => Math.floor(rnd() * X.length)); if (Math.sign(fit(ix.map((i) => X[i]), ix.map((i) => y[i]))[a]) === Math.sign(full)) k++; }
      return k / SB;
    };
    function select(order, ev, kind, forced) {
      const kept = []; let base = ev([]); const rows = [{ term: 'baseline', a: base[0], b: base[1], sign: null, kept: true }];
      for (const t of forced) { kept.push(t); const e = ev(kept); rows.push({ term: t, a: e[0], b: e[1], sign: signRate(kind, kept, t), kept: true, required: true }); base = e; }
      for (const t of order) { const tr = [...kept, t], e = ev(tr), s = signRate(kind, tr, t), ok = e[0] < base[0] && e[1] < base[1] && s >= 0.9; rows.push({ term: t, a: e[0], b: e[1], sign: s, kept: ok }); if (ok) { kept.push(t); base = e; } }
      return { kept, rows, base };
    }
    const VS = o.fixed ? { kept: o.fixed.v, rows: [] } : select(['size', ...(revOK ? ['rev'] : []), 'cat', 'age', 'growth'], (t) => { const e = evalValue(t); return [miss(e.loo), miss(e.wf)]; }, 'v', []);
    const OS = o.fixed ? { kept: o.fixed.o, rows: [] } : select(['size', ...(revOK ? ['rev'] : []), 'growth', 'chains', 'catshare', 'cat'], (t) => evalOdds(t), 'o', ['age']);
    const V = evalValue(VS.kept), ob = logit(pool.map((p) => F(p, OS.kept)), yP, lamVec(OS.kept)), baseRate = yP.reduce((a, b) => a + b, 0) / yP.length;

    // printed range: leave-one-out quantiles, widened only if the first half of walk-forward misses, then tested on the second half
    const Q0 = [0.1, 0.25, 0.75, 0.9].map((p) => q(V.loo, p)), hw = Math.floor(V.wf.length / 2), wA = V.wf.slice(0, hw), wB = V.wf.slice(hw);
    const cov = (r, lo, hi, k) => r.filter((v) => v >= lo * k && v <= hi * k).length / Math.max(1, r.length);
    let K = 1; while (K < 3 && (cov(wA, Q0[1], Q0[2], K) < 0.5 || cov(wA, Q0[0], Q0[3], K) < 0.8)) K += 0.02;
    const Q = Q0.map((v) => v * K);
    const within = (r, f) => r.filter((v) => Math.abs(v) <= Math.log(f)).length / r.length;
    const interval = { k: +K.toFixed(2), n: wB.length, raw: { p50: cov(wB, Q0[1], Q0[2], 1), p80: cov(wB, Q0[0], Q0[3], 1) }, cal: { p50: cov(wB, Q[1], Q[2], 1), p80: cov(wB, Q[0], Q[3], 1) }, x3: { loo: within(V.loo, 3), wf: within(V.wf, 3) }, x2: { loo: within(V.loo, 2), wf: within(V.wf, 2) }, p50all: { loo: cov(V.loo, Q[1], Q[2], 1), wf: cov(V.wf, Q[1], Q[2], 1) }, p80all: { loo: cov(V.loo, Q[0], Q[3], 1), wf: cov(V.wf, Q[0], Q[3], 1) } };

    let OH = null, placebo = null;
    if (!o.light) {
      const X = pool.map((p) => F(p, OS.kept)), s0 = Math.floor(pool.length * 0.6), b = logit(X.slice(0, s0), yP.slice(0, s0), lamVec(OS.kept));
      const pr = X.slice(s0).map((x) => sig(dot(b, x))), yy = yP.slice(s0), idx = pr.map((_, i) => i).sort((a, c) => pr[a] - pr[c]), bins = [];
      for (let k = 0; k < 5; k++) { const ii = idx.slice(Math.floor((k * idx.length) / 5), Math.floor(((k + 1) * idx.length) / 5)); bins.push({ n: ii.length, pred: ii.reduce((a, i) => a + pr[i], 0) / ii.length, act: ii.reduce((a, i) => a + yy[i], 0) / ii.length }); }
      let w = 0, n1 = 0, n0 = 0; idx.forEach((i, r) => { if (yy[i]) { w += r + 1; n1++; } else n0++; });
      OH = { bins, auc: n1 && n0 ? (w - (n1 * (n1 + 1)) / 2) / (n1 * n0) : NaN };
      const pv = evalValue(VS.kept, shuf(yC, 11)), po = evalOdds(OS.kept, shuf(yP, 12));
      placebo = { valueLoo: miss(pv.loo), valueWf: miss(pv.wf), oddsCv: po[0], oddsWf: po[1] };
    }
    // windows: 1, 2, 3 years, and "lifetime" = until the oldest cohort's age (how long peers were observed)
    const dH = (p, h) => (h < 3 ? h + 1 : Math.max(0, Amax - p.age));
    const price = (p, f = 1) => {
      const xv = F(p, VS.kept), mult = Math.exp(dot(V.b, xv)), ifL = mult * Math.max(p.tvl, 1e5), xo = F(p, OS.kept), F0 = sig(dot(ob, xo));
      const odds = [0, 1, 2, 3].map((h) => Math.min(1, Math.max(0, (sig(dot(ob, F(p, OS.kept, dH(p, h)))) - F0) / (1 - F0 + 1e-9))) * f);
      return { mult, ifL, F0, odds, xv, xo };
    };
    return { cats, names, F, lamVec, span, yv, evalValue, VS, OS, V, ob, baseRate, Q, Q0, interval, OH, placebo, price, revOK, yC, yP, Amax, dH };
  }

  // bootstrap refits: rank range per window, estimation range (window hd), coefficient standard errors
  function boot(M, data, B, seed, fo, hd) {
    const { comps, pool, cand } = data, Xv = comps.map((p) => M.F(p, M.VS.kept)), Xo = pool.map((p) => M.F(p, M.OS.kept)), lv = M.lamVec(M.VS.kept), lo = M.lamVec(M.OS.kept), rnd = rng(seed);
    const cx = cand.map((c) => ({ xv: M.F(c, M.VS.kept), xo: M.F(c, M.OS.kept), xh: [0, 1, 2, 3].map((h) => M.F(c, M.OS.kept, M.dH(c, h))), tv: Math.max(c.tvl, 1e5), f: c.off ? fo : 1 }));
    const rk = [0, 1, 2, 3].map(() => cand.map(() => [])), est = cand.map(() => []), cv = [], co = [];
    for (let b = 0; b < B; b++) {
      const iv = Array.from({ length: comps.length }, () => Math.floor(rnd() * comps.length)), io = Array.from({ length: pool.length }, () => Math.floor(rnd() * pool.length));
      const vb = ridge(iv.map((i) => Xv[i]), iv.map((i) => M.yC[i]), lv).b, ob = logit(io.map((i) => Xo[i]), io.map((i) => M.yP[i]), lo); cv.push(vb); co.push(ob);
      const im = [0, 1, 2, 3].map((h) => cx.map((c) => { const F0 = sig(dot(ob, c.xo)); return Math.exp(dot(vb, c.xv)) * c.tv * Math.min(1, Math.max(0, (sig(dot(ob, c.xh[h])) - F0) / (1 - F0 + 1e-9))) * c.f; }));
      im.forEach((arr, h) => arr.map((_, i) => i).sort((a, c) => arr[c] - arr[a] || a - c).forEach((i, r) => rk[h][i].push(r + 1)));
      im[hd].forEach((v, i) => est[i].push(v));
    }
    const coefs = (terms, e, s) => M.names(terms).map((n, j) => ({ name: n, est: e[j], se: sd(s.map((r) => r[j])) }));
    return { rk, est, B, value: coefs(M.VS.kept, M.V.b, cv), odds: coefs(M.OS.kept, M.ob, co) };
  }

  // ticket economics. net = drop - fees (what the leaders print); the T-bill is a benchmark, not a deduction.
  // rule 'std': FARM = net beats the T-bill and clears the $/hour bar. rule 'strict': profit over the T-bill even at the P25 value.
  const GRID = [50, 100, 250, 500, 1e3, 2e3, 5e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 1e6];
  function econ(r, s) {
    const D = Math.max(s.D === 'plan' ? Math.min(1e4, Math.max(1e3, r.tvl * 2e-4)) : +s.D, 1), el = D * s.elig, sh = el / (r.tvl + el), impl = r.ifLaunch * r.oddsH[s.H];
    const gas = r.gas * s.gasX, fees = r.steps.reduce((a, t) => a + (t.tx + t.pw * s.wk) * gas + (t.fx || 0), 0), hours = r.steps.reduce((a, t) => a + t.h + t.hw * s.wk, 0), tb = (D * s.tbill * s.wk) / 52;
    const reward = (impl * s.share * sh) / 100, low = (impl * Math.exp(s.Q1) * s.share * sh) / 100, net = reward - fees, netLow = low - fees, ex = net - tb, rate = net / hours, rateX = ex / hours;
    const v = s.rule === 'strict' ? (ex <= 0 ? 'SKIP' : netLow - tb > 0 && rateX >= s.hr ? 'FARM' : 'THIN') : net <= 0 ? 'SKIP' : net > tb && rate >= s.hr ? 'FARM' : 'THIN';
    const dn = impl * sh || 1e-12, dnO = (r.ifLaunch * s.share * sh) / 100 || 1e-12;
    return { D, sh, impl, reward, low, fees, tb, hours, net, netLow, ex, rate, rateX, v, cost: fees + tb, beShare: (fees / dn) * 100, beShareTb: ((fees + tb) / dn) * 100, beOdds: fees / dnO, beOddsTb: (fees + tb) / dnO };
  }
  const payFrom = (r, s) => { for (const d of GRID) if (econ(r, { ...s, D: d }).v === 'FARM') return d; return null; };
  const clearsHr = (r, s) => { for (const d of GRID) { const e = econ(r, { ...s, D: d }); if (e.net > 0 && e.rate >= s.hr) return d; } return null; };
  return { run, boot, econ, payFrom, clearsHr, GRID, dot, q, sig, sd, rng, miss, shuf };
});
