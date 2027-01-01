// 定位：25 个算法的差异在哪一步被抹平
// 分三层记录每期杀组：算法原始输出 → _killGuard 后 → refineWithCrossDimensions 后
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9347;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-layer-'));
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
    expression: `(function(){ window.__L=null; window.__LErr=null; window.__LDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 1800; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__LDone ? JSON.stringify({data:window.__L,err:window.__LErr}) : null',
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
    const N = 700, WARMUP = 400;
    const rnd = () => { const b=new Uint8Array(1); while(true){crypto.getRandomValues(b); if(b[0]<250) return b[0]%10;} };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(4000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const algos=Object.keys(CONFIG.ALGORITHM_NAMES);
    const A=Algorithms;

    // 拦截三层：包装 _killGuard 与 refineWithCrossDimensions 以捕获中间值
    const stage = { raw:{}, guarded:{}, refined:{} };
    let currentSample = null;

    const origGuard = A._killGuard.bind(A);
    A._killGuard = function(candidate, scores){
      const out = origGuard(candidate, scores);
      if (currentSample) currentSample.guard = { in: candidate, out, scoresWasNull: scores == null };
      return out;
    };
    const origRefine = A.refineWithCrossDimensions.bind(A);
    A.refineWithCrossDimensions = function(algName, rawResult, history){
      if (currentSample) currentSample.preRefine = rawResult.killGroup;
      const out = origRefine(algName, rawResult, history);
      if (currentSample) {
        currentSample.postRefine = out.killGroup;
        currentSample.adjusted = out.crossDimension ? out.crossDimension.adjusted : null;
        currentSample.baseKill = out.crossDimension ? out.crossDimension.baseKill : null;
        currentSample.gap = out.crossDimension ? out.crossDimension.lowPairGap : null;
      }
      return out;
    };

    let periodsWithDistinctRaw = 0, periodsWithDistinctGuarded = 0, periodsWithDistinctRefined = 0;
    let gapZeroPeriods = 0, adjustedPeriods = 0, totalPeriods = 0;
    const rawDist = {}, guardedDist = {}, refinedDist = {};
    for(const a of algos){ rawDist[a]={}; guardedDist[a]={}; refinedDist[a]={}; }

    for(let i=WARMUP;i<N;i++){
      const history=draws.slice(Math.max(0,i-500),i);
      const last=history[history.length-1];
      const raws=new Set(), guards=new Set(), refineds=new Set();
      for(const alg of algos){
        currentSample = {};
        let p=null;
        try{ p=A.predict(alg,history.slice(-3),last.combo,last.sum,last.nums,history); }catch(e){
          currentSample=null; continue;
        }
        const rawKill = currentSample.preRefine || '--';
        const guardOut = currentSample.guard ? currentSample.guard.out : null;
        const finalKill=(p&&p.killGroup)||'--';
        raws.add(rawKill); guards.add(guardOut); refineds.add(finalKill);
        rawDist[alg][rawKill]=(rawDist[alg][rawKill]||0)+1;
        guardedDist[alg][guardOut]=(guardedDist[alg][guardOut]||0)+1;
        refinedDist[alg][finalKill]=(refinedDist[alg][finalKill]||0)+1;
        if(currentSample.gap===0) gapZeroPeriods++;
        if(currentSample.adjusted===true) adjustedPeriods++;
        currentSample=null;
      }
      totalPeriods++;
      if(raws.size>1) periodsWithDistinctRaw++;
      if(guards.size>1) periodsWithDistinctGuarded++;
      if(refineds.size>1) periodsWithDistinctRefined++;
    }

    // 还原
    A._killGuard = origGuard;
    A.refineWithCrossDimensions = origRefine;

    window.__L = {
      totalPeriods, algos: algos.length,
      periodsWithDistinctRaw, periodsWithDistinctGuarded, periodsWithDistinctRefined,
      gapZeroPeriods, adjustedPeriods,
      rawDist, guardedDist, refinedDist
    };
    window.__LDone=true;
  }catch(e){ window.__LErr=String(e&&e.stack||e); window.__LDone=true; }
})();
`);

fs.writeFileSync('layer-result.json', JSON.stringify(result, null, 2));

const T = result.totalPeriods;
console.log(`共 ${T} 期 × ${result.algos} 算法\n`);
console.log('哪一层还存在算法间差异:');
console.log('-'.repeat(52));
console.log(`算法原始输出层   有差异的期数: ${result.periodsWithDistinctRaw} / ${T}  (${(result.periodsWithDistinctRaw/T*100).toFixed(1)}%)`);
console.log(`_killGuard 之后  有差异的期数: ${result.periodsWithDistinctGuarded} / ${T}  (${(result.periodsWithDistinctGuarded/T*100).toFixed(1)}%)`);
console.log(`refine 之后      有差异的期数: ${result.periodsWithDistinctRefined} / ${T}  (${(result.periodsWithDistinctRefined/T*100).toFixed(1)}%)`);
console.log('');
console.log(`lowPairGap===0 的次数: ${result.gapZeroPeriods} (占 ${(result.gapZeroPeriods/(T*result.algos)*100).toFixed(1)}%)`);
console.log(`crossDimension.adjusted===true 的次数: ${result.adjustedPeriods} (占 ${(result.adjustedPeriods/(T*result.algos)*100).toFixed(1)}%)`);

console.log('\n各算法在「原始输出层」的杀组分布（前 8 个算法）:');
console.log('-'.repeat(52));
const shown = Object.entries(result.rawDist).slice(0, 8);
for (const [alg, d] of shown) {
  const parts = Object.entries(d).map(([k, v]) => `${k}:${v}`).join('  ');
  console.log(alg.padEnd(18) + parts);
}

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
