// 为什么原版均值 75.63% 低于结构基线 76.9%？
// crossDimensionAnalysis 的 support 是对「哪个形态更可能开出」的估计；
// refine 杀掉 support 较低者 = 赌「更可能的那个会开出」。
// 若 support 排序与真实概率无关（开奖独立随机 → 必然无关），
// 这个选择就退化为一次无信息二选一，期望恒为 75%。
// 0.5*0.769 + 0.5*0.731 = 0.75  ← 精确等于随机杀一个形态的 75%
// 验证：若 support 完全无信息，均值应落在 75%；若略有信息，应高于 75%。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9353;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-sig-'));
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
    expression: `(function(){ window.__S=null; window.__SErr=null; window.__SDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 3600; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__SDone ? JSON.stringify({data:window.__S,err:window.__SErr}) : null',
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
    const N = 6000, WARMUP = 500, TEST = N - WARMUP;
    const rnd = () => { const b=new Uint8Array(1); while(true){crypto.getRandomValues(b); if(b[0]<250) return b[0]%10;} };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(7000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const A = Algorithms;

    // 策略对照：
    // S1 固定杀大单          → 期望 76.9%（若开奖真随机，理论值）
    // S2 固定杀小双          → 期望 76.9%
    // S3 杀 support 较低者   → 原版 refine 的行为
    // S4 杀 support 较高者   → 反向
    // S5 抛硬币（crypto）    → 期望 75%
    // S6 跟随上期形态反杀    → 无信息对照
    const stats = { S1:{h:0,t:0}, S2:{h:0,t:0}, S3:{h:0,t:0}, S4:{h:0,t:0}, S5:{h:0,t:0}, S6:{h:0,t:0} };
    let argminIsLowProb = 0, supportSumSampled = 0;

    for(let i=WARMUP;i<N;i++){
      const history = draws.slice(Math.max(0,i-500), i);
      const actual = draws[i];
      const prof = A.crossDimensionAnalysis(history);
      if(!prof) continue;
      const sA = prof.support['大单'], sB = prof.support['小双'];
      const argmin = sA < sB ? '大单' : (sB < sA ? '小双' : null);

      const check = (key, kill) => {
        if(!kill) return;
        stats[key].t++;
        if(kill !== actual.combo) stats[key].h++;
      };
      check('S1', '大单');
      check('S2', '小双');
      check('S3', argmin);
      check('S4', argmin === '大单' ? '小双' : '大单');
      const coin = rnd() % 2 === 0 ? '大单' : '小双';
      check('S5', coin);
      // S6: 反杀上期形态（若上期是大单则杀大单，否则杀小双）
      check('S6', history[history.length-1].combo === '大单' ? '大单' : '小双');

      if(argmin) argminIsLowProb++;
    }

    const conv = o => {
      const r = o.t ? o.h / o.t * 100 : null;
      return { hits:o.h, total:o.t, rate: r==null?null:Math.round(r*100)/100 };
    };
    const out = {};
    for(const k of Object.keys(stats)) out[k]=conv(stats[k]);

    window.__S = { N, WARMUP, TEST, results: out, argminPeriods: argminIsLowProb };
    window.__SDone=true;
  }catch(e){ window.__SErr=String(e&&e.stack||e); window.__SDone=true; }
})();
`);

fs.writeFileSync('signal-test-result.json', JSON.stringify(result, null, 2));

const R = result.results;
console.log(`样本 ${result.N} 期，实测 ${result.TEST} 期\n`);
console.log('策略'.padEnd(26) + '命中率'.padEnd(11) + '样本');
console.log('-'.repeat(50));
const labels = {
  S1: '固定杀大单（理论 76.9%）',
  S2: '固定杀小双（理论 76.9%）',
  S3: '杀 support 较低者（原版行为）',
  S4: '杀 support 较高者（反向）',
  S5: '抛硬币随机杀（理论 75%）',
  S6: '反杀上期形态（无信息对照）'
};
for (const [k, v] of Object.entries(R)) {
  console.log(labels[k].padEnd(26) + (v.rate + '%').padEnd(11) + v.total);
}
console.log('-'.repeat(50));

const se = (p, n) => Math.sqrt(p * (1 - p) / n) * 100;
const n = R.S3.total;
console.log(`\nS3 与 76.9% 的差: ${(R.S3.rate - 76.9).toFixed(2)}pp`);
console.log(`S3 与 75%   的差: ${(R.S3.rate - 75).toFixed(2)}pp`);
console.log(`n=${n} 时 76.9% 基线的标准误: ${se(0.769, n).toFixed(2)}pp`);
console.log(`S3 低于 76.9% 的 z 值: ${((76.9 - R.S3.rate) / se(0.769, n)).toFixed(2)}`);
console.log('');
console.log('判断：若 S3 显著低于 S1/S2（76.9%）而接近 75%，说明 support 排序无预测信息，');
console.log('      refine 这一步把结构保护的 76.9% 主动降到了 75%。');

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
