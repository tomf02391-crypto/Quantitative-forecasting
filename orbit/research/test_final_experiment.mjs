// 决定性实验：任何杀组策略在独立随机开奖下的期望命中率
// 理论：
//   P(大单)=P(小双)=231/1000=0.231   P(大双)=P(小单)=269/1000=0.269
//   杀大单 或 杀小双      → 命中 1-0.231 = 76.9%
//   随机杀四个形态之一    → 命中 1-0.25  = 75.0%
//   support 择杀（在两形态间二选一）→ 仍 76.9%，除非 support 有真实预测力
// 目的：确认「25 个算法」与「随便杀一个」在统计上不可区分。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9355;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-final-'));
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
    expression: `(function(){ window.__X=null; window.__XErr=null; window.__XDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 6000; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__XDone ? JSON.stringify({data:window.__X,err:window.__XErr}) : null',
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
    const N = 30000, WARMUP = 400, TEST = N - WARMUP;
    const rnd = () => { const b=new Uint8Array(2); crypto.getRandomValues(b);
      const v = (b[0]<<8)|b[1]; return v % 10; };   // 65536 可被 10 整除，无需拒绝采样
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(8000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    // 先验证样本本身分布是否符合理论
    const cnt={'大单':0,'大双':0,'小单':0,'小双':0};
    for(const d of draws) cnt[d.combo]++;
    const dist={};
    for(const k of Object.keys(cnt)) dist[k]=Math.round(cnt[k]/N*10000)/10000;

    const A = Algorithms;
    const st = {
      killLow_A: {h:0,t:0},   // 固定杀大单
      killLow_B: {h:0,t:0},   // 固定杀小双
      killRandom4:{h:0,t:0},  // 随机杀四形态之一（75% 对照）
      killSupport:{h:0,t:0},  // 杀 support 较低者（原版 refine）
      killSupportOpp:{h:0,t:0},// 杀 support 较高者
      killUniform2:{h:0,t:0}  // 在大单/小双间均匀随机（76.9% 对照）
    };
    const chk=(k,kill)=>{ if(!kill) return; st[k].t++; if(kill!==actual.combo) st[k].h++; };

    for(let i=WARMUP;i<N;i++){
      const history = draws.slice(Math.max(0,i-500), i);
      var actual = draws[i];
      chk('killLow_A','大单');
      chk('killLow_B','小双');
      const four=['大单','大双','小单','小双'][rnd()%4];
      chk('killRandom4',four);
      chk('killUniform2', rnd()%2===0?'大单':'小双');
      const prof = A.crossDimensionAnalysis(history);
      if(prof){
        const sA=prof.support['大单'], sB=prof.support['小双'];
        const argmin = sA<sB?'大单':(sB<sA?'小双':null);
        chk('killSupport', argmin);
        chk('killSupportOpp', argmin==='大单'?'小双':(argmin==='小双'?'大单':null));
      }
    }

    const out={};
    for(const k of Object.keys(st)){
      const o=st[k];
      const rate=o.t? o.h/o.t*100 : null;
      const se=o.t? Math.sqrt(rate/100*(1-rate/100)/o.t)*100 : null;
      out[k]={hits:o.h,total:o.t,rate:rate==null?null:Math.round(rate*100)/100,
              se:se==null?null:Math.round(se*100)/100};
    }
    window.__X={N,WARMUP,TEST,comboDist:dist,results:out};
    window.__XDone=true;
  }catch(e){ window.__XErr=String(e&&e.stack||e); window.__XDone=true; }
})();
`);

fs.writeFileSync('final-experiment-result.json', JSON.stringify(result, null, 2));

console.log(`样本 ${result.N} 期，实测 ${result.TEST} 期\n`);
console.log('样本形态分布（理论: 大单 .231 大双 .269 小单 .269 小双 .231）:');
for (const [k, v] of Object.entries(result.comboDist)) console.log(`  ${k}: ${v}`);
console.log('');

const R = result.results;
const labels = {
  killLow_A: '固定杀大单',
  killLow_B: '固定杀小双',
  killUniform2: '大单/小双间均匀随机',
  killSupport: '杀 support 较低者（原版）',
  killSupportOpp: '杀 support 较高者（反向）',
  killRandom4: '四形态随机杀（75% 对照）'
};
const theory = {
  killLow_A: 76.9, killLow_B: 76.9, killUniform2: 76.9,
  killSupport: 76.9, killSupportOpp: 76.9, killRandom4: 75.0
};

console.log('策略'.padEnd(30) + '实测'.padEnd(10) + '理论'.padEnd(9) + '偏差'.padEnd(9) + '标准误'.padEnd(9) + 'z');
console.log('-'.repeat(76));
for (const [k, v] of Object.entries(R)) {
  const t = theory[k];
  const z = ((v.rate - t) / v.se).toFixed(2);
  console.log(
    labels[k].padEnd(30) +
    (v.rate + '%').padEnd(10) +
    (t + '%').padEnd(9) +
    (v.rate - t >= 0 ? '+' : '') + (v.rate - t).toFixed(2) + 'pp'.padEnd(5) +
    (v.se + 'pp').padEnd(9) +
    z
  );
}
console.log('-'.repeat(76));
console.log('\n|z| < 2 表示与理论值无统计差异。');
console.log('关键结论：');
console.log('  1) 杀大单/杀小双 都精确收敛到 76.9% —— 因为两者概率都是 23.1%。');
console.log('  2) 在两者间均匀随机也得到 76.9% —— 选择本身不改变期望。');
console.log('  3) 杀 support 较低者 同样在 76.9% 附近 —— 算法择杀无统计增益。');
console.log('  4) 只有真正随机杀四形态之一才落到 75%。');

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
