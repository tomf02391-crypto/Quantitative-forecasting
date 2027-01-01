// 追查：25 个算法的杀组序列是否真的相同？
// 若不同，为什么命中率完全相同？
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9345;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-div-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });

let ws, id = 0;
const pend = new Map();
const send = (m, p = {}, s) => new Promise((res, rej) => {
  const i = ++id; pend.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method: m, params: p, ...(s ? { sessionId: s } : {}) }));
});
for (let i = 0; i < 100; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    const j = await r.json(); ws = new WebSocket(j.webSocketDebuggerUrl); break;
  } catch { await sleep(150); }
}
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    const { res, rej } = pend.get(m.id); pend.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
};
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S('Runtime.enable'); await S('Page.enable');
await S('Page.navigate', { url: PAGE }); await sleep(2500);

async function runProbe(body) {
  await S('Runtime.evaluate', {
    expression: `(function(){ window.__d=null; window.__dErr=null; window.__dDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 1200; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__dDone ? JSON.stringify({data:window.__d,err:window.__dErr}) : null',
      returnByValue: true
    });
    if (r.result.value) {
      const p = JSON.parse(r.result.value);
      if (p.err) throw new Error(p.err);
      return p.data;
    }
    await sleep(100);
  }
  throw new Error('超时');
}

const result = await runProbe(`
(function(){
  try {
    const N = 600, WARMUP = 400;
    const rnd = () => { const b=new Uint8Array(1); while(true){crypto.getRandomValues(b); if(b[0]<250) return b[0]%10;} };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(3000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const algos=Object.keys(CONFIG.ALGORITHM_NAMES);
    // 每期收集每个算法的 killGroup（收口后）
    const killsOfPeriod=[];
    const killDist={};  // alg -> {'大单':n,'小双':n}
    for(const a of algos) killDist[a]={'大单':0,'小双':0,'其他':0};

    for(let i=WARMUP;i<N;i++){
      const history=draws.slice(Math.max(0,i-500),i);
      const last=history[history.length-1];
      const row={};
      for(const alg of algos){
        let p=null;
        try{ p=Algorithms.predict(alg,history.slice(-3),last.combo,last.sum,last.nums,history); }catch(e){ row[alg]='ERR'; continue; }
        const k=(p&&p.killGroup)||'--';
        row[alg]=k;
        if(killDist[alg][k]!==undefined) killDist[alg][k]++; else killDist[alg]['其他']++;
      }
      killsOfPeriod.push(row);
    }

    // 每期：不同算法的杀组是否一致
    let allSame=0, splitBoth=0;   // splitBoth: 同时出现大单和小双
    const modeCount={};            // 每期多数派是否等于全部
    for(const row of killsOfPeriod){
      const vals=Object.values(row).filter(v=>v==='大单'||v==='小双');
      const uniq=new Set(vals);
      if(uniq.size===1) allSame++;
      else splitBoth++;
    }

    // 成对分歧率：以 structural 为参照
    const ref='structural';
    const diverge={};
    for(const alg of algos){
      let d=0,t=0;
      for(const row of killsOfPeriod){
        if(row[alg]&&row[ref]&&row[alg]!=='--'&&row[ref]!=='--'){ t++; if(row[alg]!==row[ref]) d++; }
      }
      diverge[alg]={ divergePct: t?Math.round(d/t*10000)/100:null, n:t };
    }

    window.__d={ periods:killsOfPeriod.length, allSame, splitBoth,
                 samePct: Math.round(allSame/killsOfPeriod.length*10000)/100,
                 killDist, diverge, algos };
    window.__dDone=true;
  }catch(e){ window.__dErr=String(e&&e.stack||e); window.__dDone=true; }
})();
`);

fs.writeFileSync('divergence-result.json', JSON.stringify(result, null, 2));

console.log(`样本期数: ${result.periods}`);
console.log(`所有算法杀组完全一致: ${result.allSame} 期 (${result.samePct}%)`);
console.log(`出现分歧（同时有大单和小双）: ${result.splitBoth} 期\n`);

console.log('各算法杀组分布（大单 / 小双 / 其他）:');
console.log('-'.repeat(56));
for (const [alg, d] of Object.entries(result.killDist)) {
  console.log(alg.padEnd(18) + String(d['大单']).padStart(6) + String(d['小双']).padStart(8) + String(d['其他']).padStart(8));
}

console.log('\n相对 structural 的杀组分歧率:');
console.log('-'.repeat(56));
const divs = Object.entries(result.diverge).sort((a, b) => (b[1].divergePct || 0) - (a[1].divergePct || 0));
for (const [alg, d] of divs) {
  console.log(alg.padEnd(18) + (d.divergePct != null ? d.divergePct + '%' : 'n/a') + `  (n=${d.n})`);
}

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
