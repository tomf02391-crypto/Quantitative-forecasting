// 方案验证：把 refineWithCrossDimensions 改为「不改变结论」后，
// 25 个算法是否恢复分化？命中率怎么变？这是 v7.3 修改的预期效果。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9351;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-fix-'));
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
    expression: `(function(){ window.__F=null; window.__FErr=null; window.__FDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 1800; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__FDone ? JSON.stringify({data:window.__F,err:window.__FErr}) : null',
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
    const N = 2000, WARMUP = 400, TEST = N - WARMUP;
    const rnd = () => { const b=new Uint8Array(1); while(true){crypto.getRandomValues(b); if(b[0]<250) return b[0]%10;} };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(6000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const algos=Object.keys(CONFIG.ALGORITHM_NAMES);
    const A=Algorithms;
    const mode = {
      // 修复方案 A：refine 只记录交叉证据，不改变 killGroup
      'A_不改变结论': (algName, raw, history) => {
        const out = origRefine(algName, raw, history);
        out.killGroup = out.crossDimension ? out.crossDimension.baseKill : raw.killGroup;
        out.predictCombos = A._combosWithGuard(out.killGroup, null);
        if (out.crossDimension) out.crossDimension.adjusted = false;
        return out;
      },
      // 修复方案 B：按原注释意图，55% 先验偏好真正生效（放大 baseKill 权重）
      'B_先验真生效': (algName, raw, history) => {
        const prof = A.crossDimensionAnalysis(history);
        if (!prof) return raw;
        const allowed = (CONFIG.KILL_GUARD || ['大单','小双']).slice();
        const baseKill = allowed.includes(raw.killGroup) ? raw.killGroup : A._killGuard(raw.killGroup, null);
        const a = allowed[0], b = allowed[1];
        const pa = prof.support[a] || 0, pb = prof.support[b] || 0;
        const high = Math.max(pa, pb), low = Math.min(pa, pb);
        const crossRisk = c => high === low ? 0.5 : (high - prof.support[c]) / (high - low);
        // 关键改动：先验项系数从 0.1 提到 1.0，与 crossRisk 项同量级
        const combined = c => (c === baseKill ? 1.0 : 0.0) + 0.45 * (crossRisk(c) - 0.5) * 2;
        const refined = combined(a) === combined(b) ? baseKill : (combined(a) > combined(b) ? a : b);
        raw.killGroup = refined;
        raw.predictCombos = A._combosWithGuard(refined, null);
        return raw;
      }
    };

    const origRefine = A.refineWithCrossDimensions.bind(A);
    const origPredict = A.predict.bind(A);

    const out = {};

    // 基线：原样
    {
      const perAlg = {};
      let agreeAll = 0;
      for(const alg of algos) perAlg[alg] = { hits:0, total:0 };
      for(let i=WARMUP;i<N;i++){
        const history = draws.slice(Math.max(0,i-500), i);
        const last = history[history.length-1];
        const kills = new Set();
        for(const alg of algos){
          const p = origPredict(alg, history.slice(-3), last.combo, last.sum, last.nums, history);
          if(!p || !p.killGroup || p.killGroup==='--') continue;
          kills.add(p.killGroup);
          perAlg[alg].total++;
          if(p.killGroup !== draws[i].combo) perAlg[alg].hits++;
        }
        if(kills.size===1) agreeAll++;
      }
      const rates = Object.values(perAlg).map(v=> v.total? v.hits/v.total*100 : null).filter(v=>v!=null);
      out['baseline_原版'] = {
        agreePct: Math.round(agreeAll/TEST*10000)/100,
        meanRate: Math.round(rates.reduce((a,b)=>a+b,0)/rates.length*100)/100,
        sd: Math.round(Math.sqrt(rates.reduce((a,b)=>a+(b-rates.reduce((x,y)=>x+y,0)/rates.length)**2,0)/rates.length)*100)/100,
        distinctRates: new Set(rates.map(r=>r.toFixed(2))).size
      };
    }

    // 各修复方案
    for(const [name, fn] of Object.entries(mode)){
      A.refineWithCrossDimensions = fn;
      // 清空 predicate 缓存，避免复用
      const perAlg = {};
      let agreeAll = 0;
      for(const alg of algos) perAlg[alg] = { hits:0, total:0 };
      for(let i=WARMUP;i<N;i++){
        const history = draws.slice(Math.max(0,i-500), i);
        const last = history[history.length-1];
        const kills = new Set();
        for(const alg of algos){
          let p;
          try { p = origPredict(alg, history.slice(-3), last.combo, last.sum, last.nums, history); }
          catch(e){ continue; }
          if(!p || !p.killGroup || p.killGroup==='--') continue;
          kills.add(p.killGroup);
          perAlg[alg].total++;
          if(p.killGroup !== draws[i].combo) perAlg[alg].hits++;
        }
        if(kills.size===1) agreeAll++;
      }
      const rates = Object.values(perAlg).map(v=> v.total? v.hits/v.total*100 : null).filter(v=>v!=null);
      const mean = rates.reduce((a,b)=>a+b,0)/rates.length;
      out[name] = {
        agreePct: Math.round(agreeAll/TEST*10000)/100,
        meanRate: Math.round(mean*100)/100,
        sd: Math.round(Math.sqrt(rates.reduce((a,b)=>a+(b-mean)**2,0)/rates.length)*100)/100,
        distinctRates: new Set(rates.map(r=>r.toFixed(2))).size,
        minRate: Math.round(Math.min(...rates)*100)/100,
        maxRate: Math.round(Math.max(...rates)*100)/100
      };
    }

    A.refineWithCrossDimensions = origRefine;

    window.__F = { N, WARMUP, TEST, results: out };
    window.__FDone=true;
  }catch(e){ window.__FErr=String(e&&e.stack||e); window.__FDone=true; }
})();
`);

fs.writeFileSync('fix-simulation-result.json', JSON.stringify(result, null, 2));

console.log(`样本 ${result.N} 期，实测 ${result.TEST} 期 × 25 算法\n`);
console.log('方案'.padEnd(16) + '全算法一致率'.padEnd(14) + '均值命中'.padEnd(11) + '标准差'.padEnd(10) + '不同取值数');
console.log('-'.repeat(64));
for (const [name, r] of Object.entries(result.results)) {
  console.log(
    name.padEnd(16) +
    (r.agreePct + '%').padEnd(14) +
    (r.meanRate + '%').padEnd(11) +
    (r.sd + 'pp').padEnd(10) +
    r.distinctRates
  );
}
console.log('-'.repeat(64));
console.log('说明：');
console.log('  全算法一致率 = 同一期 25 个算法给出完全相同杀组的比例。100% 表示算法身份无意义。');
console.log('  不同取值数 = 25 个算法的命中率取到多少个不同的值。1 表示全部相同。');
console.log('  均值命中率应落在 76.9%（结构基线）附近，任何方案都不该显著偏离——因为开奖独立随机。');

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
