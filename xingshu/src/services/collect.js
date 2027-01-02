// 采集服务：双源抓取 → 仲裁 → 落库（Postgres 唯一真相源）
import { config } from "../core/config.js";
import { fetchDrawsHelp, fetchDrawsYu28, arbitrate, continuityCheck } from "../data/collector.js";
import { upsertDraws, dbStats } from "../data/store.js";
import fs from "node:fs";
let seeded=false;
async function seedHistory(){
  if(seeded) return; seeded=true;
  try{
    const st=await dbStats();
    if(Number(st?.draws||0)>=4000) return;
    const seed=JSON.parse(fs.readFileSync(new URL("../../data/draws-seed.json",import.meta.url),"utf8"));
    let n=0; for(let i=0;i<seed.length;i+=500) n+=await upsertDraws(seed.slice(i,i+500));
    console.log(`[collect] seeded history draws: ${n}`);
  }catch(e){ console.warn("[collect] seed:",e.message); }
}

export async function collectOnce() {
  await seedHistory();
  try {
    const helpDraws = await fetchDrawsHelp(20);
    let yuDraws = [];
    if (config.yu28Key) {
      try { yuDraws = await fetchDrawsYu28(20, config.yu28Key); }
      catch (e) { console.warn("[collect] yu28:", e.message); }
    }
    const arb = arbitrate(helpDraws, yuDraws);
    if (arb.conflicts.length) console.warn("[collect] CONFLICTS:", JSON.stringify(arb.conflicts.map(c => c.nbr)));
    const all = [...arb.confirmed, ...arb.single];
    const cont = continuityCheck(all);
    if (!cont.ok) console.warn("[collect] gaps in last20:", JSON.stringify(cont.gaps));
    const n = await upsertDraws(all);
    if (n) console.log(`[collect] upserted ${n} draws (confirmed=${arb.stats.confirmed} single=${arb.stats.single} conflict=${arb.stats.conflicts})`);
  } catch (e) { console.warn("[collect]", e.message); }
}
