// v7.3 专项测试：算法分化恢复 + 置信区间/判定正确性
// 覆盖：
//   1) refine 不再覆盖算法结论（25 个算法同期应有分歧）
//   2) _killGuard 仍然强制生效（杀组只能是大单/小单/小双之一，且必须是低概率形态）
//   3) Wilson 置信区间落在 [0,100]，且包含点估计
//   4) 判定结论与区间/基线的逻辑一致
//   5) 算法对比行渲染出 verdict-pill 与置信区间条
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9361;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-v73-'));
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

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (!ok && detail ? ' — ' + detail : ''));
}

async function runProbe(body) {
  await S('Runtime.evaluate', {
    expression: `(function(){ window.__T=null; window.__TErr=null; window.__TDone=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return true; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 1800; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__TDone ? JSON.stringify({data:window.__T,err:window.__TErr}) : null',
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

// ---- 1 & 2：算法分化 + 结构保护 ----
const diverge = await runProbe(`
(function(){
  try {
    const N = 700, WARMUP = 400;
    const rnd = () => { const b=new Uint8Array(2); crypto.getRandomValues(b); return ((b[0]<<8)|b[1]) % 10; };
    const draws=[];
    for(let i=0;i<N;i++){ const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      draws.push({period:String(9000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0}); }

    const algos=Object.keys(CONFIG.ALGORITHM_NAMES);
    const lowProb = CONFIG.KILL_GUARD || ['大单','小双'];
    let periods = 0, distinctPeriods = 0;
    let guardViolations = 0, totalKills = 0;
    const killDist = {};

    for(let i=WARMUP;i<N;i++){
      const history = draws.slice(Math.max(0,i-500), i);
      const last = history[history.length-1];
      const kills = new Set();
      for(const alg of algos){
        let p=null;
        try { p = Algorithms.predict(alg, history.slice(-3), last.combo, last.sum, last.nums, history); }
        catch(e){ continue; }
        if(!p || !p.killGroup || p.killGroup==='--') continue;
        kills.add(p.killGroup);
        totalKills++;
        killDist[p.killGroup] = (killDist[p.killGroup]||0)+1;
        // 结构保护必须生效：杀组只能是低概率形态
        if(!lowProb.includes(p.killGroup)) guardViolations++;
      }
      periods++;
      if(kills.size>1) distinctPeriods++;
    }

    window.__T = {
      periods, distinctPeriods,
      divergePct: Math.round(distinctPeriods/periods*10000)/100,
      guardViolations, totalKills, killDist, lowProb,
      algorithms: algos.length
    };
    window.__TDone=true;
  }catch(e){ window.__TErr=String(e&&e.stack||e); window.__TDone=true; }
})();
`);

check('1a 25 个算法恢复各自判断（同期存在分歧）',
  diverge.divergePct > 90,
  `分歧期占比 ${diverge.divergePct}%（塌缩时会接近 0%）`);
check('1b 结构保护仍然强制生效（无违规杀组）',
  diverge.guardViolations === 0,
  `违规 ${diverge.guardViolations}/${diverge.totalKills}；杀组分布 ${JSON.stringify(diverge.killDist)}`);
check('1c 杀组只落在两个低概率形态',
  Object.keys(diverge.killDist).every((k) => diverge.lowProb.includes(k)),
  JSON.stringify(Object.keys(diverge.killDist)));

// ---- 3 & 4：统计判定逻辑 ----
// 需要先让 Stats 真正算出预测记录，否则 total=0、区间为 null。
const stats = await runProbe(`
(function(){
  try {
    const mk = (p,n) => { const s=n.reduce((a,b)=>a+b,0);
      return { period:String(p), nums:n, sum:s, combo:Utils.judgeSizeOdd(s), opentime:'', opentimeStamp:0 }; };
    const draws=[];
    // 造 200 期有真实变化的数据（用密码学随机，保证各算法有分歧）
    const rnd = () => { const b=new Uint8Array(2); crypto.getRandomValues(b); return ((b[0]<<8)|b[1]) % 10; };
    for(let i=0;i<200;i++){
      const nums=[rnd(),rnd(),rnd()];
      draws.push(mk(1000000+i, nums));
    }
    Data.draws = draws;
    Stats.records = {}; Stats._statsKey=''; Stats._stats={};

    // 同步补齐最近 60 期的预测记录（ensureWindow 是异步分片的，这里直接同步算）
    const algs = Object.keys(CONFIG.ALGORITHM_NAMES);
    const start = Math.max(4, draws.length - 60);
    for (let i = start; i < draws.length; i++) {
      const target = draws[i];
      const history = draws.slice(Math.max(0, i - 500), i);
      for (const alg of algs) {
        if (!Stats.records[alg]) Stats.records[alg] = {};
        const p = Stats._predict(alg, history);
        if (!p) { Stats.records[alg][target.period] = { k:'--', c:['--','--'], cf:null, h:null, x:1 }; continue; }
        Stats.records[alg][target.period] = {
          k: p.k, c: p.c, cf: p.cf,
          h: Utils.isKillHit(p.k, target.combo) ? 1 : 0,
          s: target.combo, n: target.nums.join('')
        };
      }
    }
    Stats._statsKey = ''; Stats._stats = {};

    const all = Stats.getAllStats();
    const list = Object.entries(all).filter(([k])=>k in CONFIG.ALGORITHM_NAMES && all[k].total > 0);
    const sample = list.slice(0,5).map(([k,v])=>({
      alg:k, total:v.total, rate:v.rate, ciLow:v.ciLow, ciHigh:v.ciHigh,
      verdict:v.verdict, lift:v.lift, baseline:v.baseline, z:v.z
    }));

    let bad = 0, checked = 0;
    for(const [k,v] of list){
      if(v.total===0 || v.ciLow==null) continue;
      checked++;
      if(!(v.ciLow >= 0 && v.ciLow <= v.rate + 1e-9 && v.rate <= v.ciHigh + 1e-9 && v.ciHigh <= 100)) bad++;
    }
    let verdictBad = 0;
    for(const [k,v] of list){
      if(v.total===0 || v.ciLow==null) continue;
      const B = v.baseline;
      let expect;
      if(v.total < 20) expect='insufficient';
      else if(v.ciLow > B) expect='better';
      else if(v.ciHigh < B) expect='worse';
      else expect='equal';
      if(v.verdict !== expect) verdictBad++;
    }

    window.__T = { sample, checked, bad, verdictBad, totalAlgs: list.length, withRecords: list.length };
    window.__TDone=true;
  }catch(e){ window.__TErr=String(e&&e.stack||e); window.__TDone=true; }
})();
`);

check('3a 置信区间结构合法（lo ≤ 点估计 ≤ hi，且在 0–100 内）',
  stats.checked > 0 && stats.bad === 0, `合格 ${stats.checked - stats.bad}/${stats.checked}`);
check('4a 判定结论与区间/基线逻辑一致',
  stats.checked > 0 && stats.verdictBad === 0, `不一致 ${stats.verdictBad}/${stats.checked}`);
check('4b 每个算法都算出 baseline=76.9',
  stats.sample.length > 0 && stats.sample.every((s) => Math.abs(s.baseline - 76.9) < 1e-6),
  JSON.stringify(stats.sample.map((s) => s.baseline)));

// ---- 5：界面渲染 ----
const ui = await S('Runtime.evaluate', {
  expression: `(function(){
    try {
      UI.renderCompare();
      const rows = document.querySelectorAll('#compare-list .algo-row');
      const pills = document.querySelectorAll('#compare-list .verdict-pill');
      const ciBars = document.querySelectorAll('#compare-list .ci-track');
      const head = document.querySelector('#conf-wrap .conf-head span');
      return JSON.stringify({
        rows: rows.length, pills: pills.length, ciBars: ciBars.length,
        pillTexts: Array.from(pills).slice(0,4).map(p=>p.textContent),
        confHead: head ? head.textContent : null
      });
    } catch(e) { return JSON.stringify({err:String(e)}); }
  })()`,
  returnByValue: true
});
const uiData = JSON.parse(ui.result.value);
check('5a 算法对比行渲染出判定徽标',
  uiData.pills > 0 && uiData.rows > 0, JSON.stringify(uiData));
check('5b 算法对比行渲染出置信区间条',
  uiData.ciBars > 0, JSON.stringify({ ciBars: uiData.ciBars }));
check('5c 预测区标题为「择杀倾向」',
  /择杀倾向/.test(uiData.confHead || ''), String(uiData.confHead));

ws.close(); chrome.kill();
await sleep(300);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed === results.length ? 'ALL PASS' : 'FAILURES'}  ${passed}/${results.length} 通过`);
if (passed !== results.length) {
  for (const r of results) if (!r.ok) console.log('   - ' + r.name + ' ' + (r.detail || ''));
  process.exit(1);
}
