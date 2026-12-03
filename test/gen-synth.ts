// SYNTHETIC snapshot, only to test the pipeline offline. Never ship its numbers as real.
import { writeFileSync } from 'node:fs';
let s = 42; const r = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const g = () => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r());
const sig = (z: number) => 1 / (1 + Math.exp(-z));
const cats = ['Lending', 'Dexs', 'Yield', 'Derivatives', 'RWA', 'Risk Curators', 'CDP', 'Liquid Staking', 'Bridge', 'CEX', 'Yield Aggregator'];
const chains = ['Ethereum', 'Base', 'Arbitrum', 'Solana', 'BSC', 'Optimism', 'Polygon'];
const catFx: Record<string, number> = { Lending: 0.3, Dexs: 0.1, Derivatives: 0.4, RWA: -0.3, 'Risk Curators': -0.5, CDP: 0.2 };
const NOW = Date.parse('2026-11-14') / 1000, out: any[] = [];
for (let i = 0; i < 758; i++) {
  const tvl = Math.min(8e9, Math.exp(15.5 + 1.9 * g())), cat = cats[Math.floor(r() * cats.length)], age = r() * r() * 5.5;
  const tok = r() < sig(-1.1 + 0.3 * Math.log(tvl / 1e7) + 0.6 * age);
  out.push({ slug: `synth-${i}`, name: `Synth ${i}${i % 40 === 7 ? ' v2' : ''}`, category: cat, chains: [chains[Math.floor(r() * 7)], ...(r() < 0.3 ? ['Base'] : [])],
    tvl, change_7d: 8 * g(), listedAt: Math.round(NOW - age * 31557600), symbol: tok ? `S${i}` : '-',
    mcap: tok ? tvl * Math.exp(-1.1 - 0.25 * Math.log(tvl / 1e7) + (catFx[cat] ?? 0) + 0.6 * g()) : 0 });
}
out.push({ slug: 'staked-synth-1', name: 'Staked Synth 1', category: 'Liquid Staking', chains: ['Ethereum'], tvl: 3e8, change_7d: 0, listedAt: NOW - 4e7, symbol: '-', mcap: 0, wrapOf: 'synth-1' });
const watchlist = out.filter((p) => p.symbol === '-' && !/CEX|Bridge|Liquid/.test(p.category)).slice(0, 40).map((p) => p.slug);
writeFileSync('test/synth.json', JSON.stringify({ asOf: '2026-11-14', synthetic: true, protocols: out, watchlist }));
