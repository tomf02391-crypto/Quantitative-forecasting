// 算法有效性实证：25 个算法在独立随机开奖下的真实命中率分布
// 原理：PC28 每期是 3 个 0-9 的独立均匀整数，期期独立。
//       用密码学随机数生成的大样本，与真实开奖在统计上不可区分。
//       若 25 个算法真有预测力，命中率应显著高于 76.9% 结构基线。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9343;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-eff-'));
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
    const j = await r.json();
    ws = new WebSocket(j.webSocketDebuggerUrl);
    break;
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
await S('Runtime.enable');
await S('Page.enable');
await S('Page.navigate', { url: PAGE });
await sleep(2500);

// 顶层 const 不挂 window；注入 <script> 与页面共享同一个全局词法作用域。
// 结果先放进 window.__eff，再用直接 evaluate 读回（两条路径都已验证可行）。
async function runProbe(body) {
  const inject = `(function(){
    window.__effDone = false; window.__effErr = null;
    const tag = document.createElement('script');
    tag.textContent = ${JSON.stringify(body)};
    document.documentElement.appendChild(tag);
    tag.remove();
    return true;
  })()`;
  await S('Runtime.evaluate', { expression: inject, returnByValue: true });
  for (let i = 0; i < 1200; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__effDone ? JSON.stringify({ok:true,data:window.__eff,err:window.__effErr}) : null',
      returnByValue: true
    });
    if (r.result.value) {
      const parsed = JSON.parse(r.result.value);
      if (!parsed.ok) throw new Error(parsed.err);
      return parsed.data;
    }
    await sleep(100);
  }
  throw new Error('探针超时');
}

const BODY = `
(function(){
  try {
    const N = 2200, WARMUP = 400;
    const rnd = () => { const b = new Uint8Array(1);
      while (true) { crypto.getRandomValues(b); if (b[0] < 250) return b[0] % 10; } };
    const draws = [];
    for (let i = 0; i < N; i++) {
      const nums = [rnd(), rnd(), rnd()];
      const sum = nums[0] + nums[1] + nums[2];
      draws.push({ period: String(2000000 + i), nums, sum,
                   combo: Utils.judgeSizeOdd(sum), opentime: '', opentimeStamp: 0 });
    }

    const algos = Object.keys(CONFIG.ALGORITHM_NAMES);
    const out = {};
    for (const alg of algos) {
      let hits = 0, total = 0, skipped = 0;
      for (let i = WARMUP; i < N; i++) {
        const history = draws.slice(Math.max(0, i - 500), i);
        const last = history[history.length - 1];
        let p = null;
        try {
          p = Algorithms.predict(alg, history.slice(-3), last.combo, last.sum, last.nums, history);
        } catch (e) { skipped++; continue; }
        if (!p || !p.killGroup || p.killGroup === '--') { skipped++; continue; }
        total++;
        if (p.killGroup !== draws[i].combo) hits++;
      }
      out[alg] = { name: CONFIG.ALGORITHM_NAMES[alg], hits, total, skipped,
                   rate: total ? Math.round(hits / total * 10000) / 100 : null };
    }

    // 结构保护的理论下限：只杀 23.1% 形态时的期望命中率
    // 三种命中方式：杀大单中(76.9%)、杀小双中(76.9%)  → 期望恒为 76.9%
    // 对照组：完全随机杀一个形态 = 75%
    window.__eff = { N, WARMUP, tested: N - WARMUP, algorithms: out };
    window.__effDone = true;
  } catch (e) { window.__effErr = String(e && e.stack || e); window.__effDone = true; }
})();
`;

const result = await runProbe(BODY);
fs.writeFileSync('backtest-result.json', JSON.stringify(result, null, 2));

const rows = Object.entries(result.algorithms)
  .filter(([, v]) => v.rate != null)
  .map(([k, v]) => ({ alg: k, name: v.name, rate: v.rate, total: v.total, skipped: v.skipped }))
  .sort((a, b) => b.rate - a.rate);

console.log(`样本 ${result.N} 期，热身 ${result.WARMUP} 期，实测 ${result.tested} 期（每算法）\n`);
console.log('算法'.padEnd(18) + '名称'.padEnd(14) + '命中率'.padEnd(10) + '有效样本');
console.log('-'.repeat(56));
for (const r of rows) {
  console.log(r.alg.padEnd(18) + r.name.padEnd(14) + (r.rate + '%').padEnd(10) + r.total);
}

const rates = rows.map((r) => r.rate);
const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
const sd = Math.sqrt(rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length);
// 单个算法 n=1800 期时，76.9% 基线的标准误约 sqrt(0.769*0.231/1800)=0.99%
const se = Math.sqrt(0.769 * 0.231 / 1800) * 100;
console.log('-'.repeat(56));
console.log(`算法数 ${rows.length}   均值 ${mean.toFixed(2)}%   标准差 ${sd.toFixed(2)}%`);
console.log(`最高 ${Math.max(...rates)}%   最低 ${Math.min(...rates)}%`);
console.log(`相对 76.9% 结构基线: ${(mean - 76.9 >= 0 ? '+' : '')}${(mean - 76.9).toFixed(2)}pp`);
console.log(`相对 75%   随机基线: ${(mean - 75 >= 0 ? '+' : '')}${(mean - 75).toFixed(2)}pp`);
console.log(`单算法标准误约 ${se.toFixed(2)}%（n=1800），均值标准误约 ${(se / Math.sqrt(rows.length)).toFixed(2)}%`);
console.log(`\n判据：若均值落在 76.9% ± 2×${(se / Math.sqrt(rows.length)).toFixed(2)}% 内，说明算法与结构基线无统计差异。`);

ws.close(); chrome.kill();
await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
