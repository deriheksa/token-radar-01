import { writeFileSync } from 'node:fs';
// tiny/odd snapshot: missing fields, no watchlist, zero TVL, duplicate names, no chains
const ps:any[]=[];for(let i=0;i<260;i++){const tok=i%3===0;ps.push({name:'E'+i,slug:'e'+i,category:i%7?'Dexs':'Lending',tvl:i%50===0?0:1e6*(1+i),change_7d:i%9?(i%13)-6:undefined,listedAt:1.6e9+i*1e6,symbol:tok?'T'+i:'-',mcap:tok&&i%6?1e6*(2+i%11)*(1+i):0,chains:i%17?['Ethereum']:[]})}
writeFileSync('test/edge.json',JSON.stringify({asOf:'2026-11-14',protocols:ps}));
