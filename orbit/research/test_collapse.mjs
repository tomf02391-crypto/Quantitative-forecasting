// 验证核心猜想：refineWithCrossDimensions 是否把所有算法都变成同一个纯函数
// 从源码看：
//   crossRisk(c) = (high - support[c]) / (high - low)   且 {support[a],support[b]} = {high, low}
//   → crossRisk ∈ {0,1} 精确取值，crossRisk(a) - crossRisk(b) = ±1
//   combined(c)  = (c === baseKill ? 0.55 : 0.45) + 0.45 * (crossRisk(c) - 0.5)
//   → baseKill 偏好项最大只有 ±0.1，而 crossRisk 项是 ±0.45
//   → baseKill 永远无法翻转结论，refined 恒等于「support 较低的那一个」
// 若猜想成立：refined 必须 100% 等于 argmin(support)，且与 algName 完全无关。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9349;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-collapse-'));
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
    expression: `(function(){ window.__C=null; window.__CErr=null; window.__CDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 1800; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__CDone ? JSON.stringify({data:window.__C,err:window.__CErr}) : null',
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
    const N = 900, WARMUP = 400;
    const rnd = () => { const b=new Uint8Array(1); while(true){crypto.getRandomValues(b); if(b[0]<250) return b[0]%10;} };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(5000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const algos=Object.keys(CONFIG.ALGORITHM_NAMES);
    const A=Algorithms;

    // 检查 1：refined 是否恒等于 support 较低者
    let matchArgmin = 0, checked = 0, tieCount = 0;
    // 检查 2：refined 是否与 algName 完全无关（同期内所有算法同值）
    let allAlgorithmsAgree = 0, periods = 0;
    // 检查 3：crossRisk 是否精确取 {0,1}
    let crIsBinary = 0, crSamples = 0;
    // 检查 4：用随机伪 algName 调用 refine，是否也得到同一结果
    let pseudoAgree = 0, pseudoChecked = 0;

    for(let i=WARMUP;i<N;i++){
      const history=draws.slice(Math.max(0,i-500),i);
      const last=history[history.length-1];
      const prof = A.crossDimensionAnalysis(history);
      if(!prof) continue;
      const supp = prof.support;
      const sA = supp['大单'], sB = supp['小双'];
      const argmin = sA < sB ? '大单' : (sB < sA ? '小双' : null);

      const results = [];
      for(const alg of algos){
        const raw = A.predict(alg,history.slice(-3),last.combo,last.sum,last.nums,
                              // 传截断历史以绕过内部 predict 的收口，这里我们只看最终 killGroup
                              history);
        const k=(raw&&raw.killGroup)||'--';
        results.push(k);
        checked++;
        if(k===argmin) matchArgmin++;
        if(argmin===null) tieCount++;
      }
      periods++;
      const uniq=new Set(results);
      if(uniq.size===1) allAlgorithmsAgree++;

      // 检查 3+4：直接用任意 baseKill 调 refine，看是否仍等于 argmin
      for(const bk of ['大单','小双']){
        const fakeResult = { killGroup: bk, predictCombos: ['--','--'] };
        const out = A.refineWithCrossDimensions('__probe__', fakeResult, history);
        pseudoChecked++;
        if(out.killGroup===argmin) pseudoAgree++;
        const cd = out.crossDimension;
        if(cd){ /* support 已记录 */ }
      }
      // crossRisk 二元性：support[a]-support[b] 归一化后必为 ±1
      crSamples++;
      if(sA!==sB) crIsBinary++;
    }

    window.__C = {
      periods, algorithms: algos.length,
      matchArgmin, checked, argminMatchPct: checked? Math.round(matchArgmin/checked*10000)/100 : null,
      tieCount,
      allAlgorithmsAgree, agreePct: Math.round(allAlgorithmsAgree/periods*10000)/100,
      pseudoAgree, pseudoChecked, pseudoAgreePct: Math.round(pseudoAgree/pseudoChecked*10000)/100,
      crIsBinary, crSamples,
      _note: 'crIsBinary 表示 support[a]!=support[b] 的次数，此时 crossRisk 必取 {0,1}'
    };
    window.__CDone=true;
  }catch(e){ window.__CErr=String(e&&e.stack||e); window.__CDone=true; }
})();
`);

fs.writeFileSync('collapse-result.json', JSON.stringify(result, null, 2));

console.log(`样本 ${result.periods} 期 × ${result.algorithms} 算法\n`);
console.log('猜想：refineWithCrossDimensions 把所有算法都变成「杀 support 较低者」');
console.log('-'.repeat(62));
console.log(`最终杀组 == argmin(support) 的比例: ${result.argminMatchPct}%  (${result.matchArgmin}/${result.checked})`);
console.log(`同期内全部 ${result.algorithms} 个算法结论一致的比例: ${result.agreePct}%  (${result.allAlgorithmsAgree}/${result.periods})`);
console.log(`用伪造 algName '__probe__' 调 refine，仍等于 argmin 的比例: ${result.pseudoAgreePct}%  (${result.pseudoAgree}/${result.pseudoChecked})`);
console.log(`support[a] != support[b] 的期数: ${result.crIsBinary}/${result.crSamples} (此时 crossRisk 精确取 0 和 1)`);
console.log('');
const verdict = result.argminMatchPct === 100 && result.agreePct === 100 && result.pseudoAgreePct === 100;
console.log(verdict
  ? '结论：猜想成立。算法的身份（algName）对最终输出零影响，25 路算法 = 同一个函数。'
  : '结论：猜想不成立或部分成立，需要进一步定位。');

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
