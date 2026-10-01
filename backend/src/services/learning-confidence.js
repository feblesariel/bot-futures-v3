// Deterministic block bootstrap by symbol-day, not individual correlated trades.
function confidence(items,halfLifeDays=90,asOf=Date.now()){
 const groups=new Map();
 for(const p of items){const date=new Date(p.closedAt);if(!Number.isFinite(date.getTime())||p.realizedR==null||!Number.isFinite(Number(p.realizedR)))continue;
  const key=`${p.symbol||'UNKNOWN'}:${date.toISOString().slice(0,10)}`,w=.5**(Math.max(0,(asOf-date.getTime())/86400000)/Math.max(1,halfLifeDays));
  const group=groups.get(key)||{weight:0,value:0};group.weight+=w;group.value+=w*Number(p.realizedR||0);groups.set(key,group);
 }
 const blocks=[...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>v);
 if(blocks.length<2)return {method:'SYMBOL_DAY_BLOCK_BOOTSTRAP',clusterCount:blocks.length,confidenceInterval:null,asOf};
 let seed=0x31a1fa;
 const samples=[];const random=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
 for(let iteration=0;iteration<1000;iteration++){let weight=0,value=0;for(let i=0;i<blocks.length;i++){const b=blocks[Math.floor(random()*blocks.length)];weight+=b.weight;value+=b.value;}samples.push(value/Math.max(weight,1e-12));}
 samples.sort((a,b)=>a-b);
 return {method:'SYMBOL_DAY_BLOCK_BOOTSTRAP',clusterCount:blocks.length,confidenceInterval:[Number(samples[24].toFixed(6)),Number(samples[974].toFixed(6))],confidenceLevel:.95,replicates:1000,asOf};
}
module.exports={confidence};
