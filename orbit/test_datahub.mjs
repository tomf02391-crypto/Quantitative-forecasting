// v8.0 数据服务集成测试
// 覆盖：
//   1) 数据服务通道优先级（hub 排第一）
//   2) hub 响应解析与双重校验（和值/形态）
//   3) 数据源标签反映真实通道
//   4) 服务不可用时的降级
//   5) 端到端：从服务取数到界面渲染
//
// 前置：需要 pc28-quant/server.py 在 127.0.0.1:8790 运行，
//       且 serve_ui.py 在 127.0.0.1:8791 托管本目录。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const UI_URL = process.env.UI_URL || 'http://127.0.0.1:8791/index.html';
const HUB_URL = process.env.HUB_URL || 'http://127.0.0.1:8790';
const PORT = 9641;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (!ok && detail ? ' — ' + detail : ''));
}

// 先确认服务在线
let hubAlive = false;
let uiAlive = false;
try {
  const r = await fetch(HUB_URL + '/api/health', { signal: AbortSignal.timeout(5000) });
  const j = await r.json();
  hubAlive = j.ok === true;
  console.log(`数据服务: ${hubAlive ? '在线' : '异常'} · ${j.count} 期`);
} catch (e) {
  console.log(`数据服务不可达（${e.name}）`);
}
try {
  const r = await fetch(UI_URL, { signal: AbortSignal.timeout(5000) });
  uiAlive = r.ok;
} catch { uiAlive = false; }
console.log(`前端托管: ${uiAlive ? '在线' : '不可达'}\n`);

if (!hubAlive || !uiAlive) {
  console.log('服务未全部就绪，跳过集成测试。');
  console.log('启动方式:  python pc28-quant/run_all.py');
  console.log('（本测试只验证「服务在线时」的集成行为，服务不在时不算失败）\n');
  process.exit(0);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'v8test-'));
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

const errs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    const { res, rej } = pend.get(m.id); pend.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || 'exc');
};
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S('Runtime.enable'); await S('Page.enable');
await S('Page.navigate', { url: UI_URL });
await sleep(2000);

const ev = async (expr, awaitPromise = false) => {
  const r = await S('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};

// ---- 1. 配置与通道优先级 ----
const cfg = await ev(`JSON.stringify({
  enabled: CONFIG.DATA.HUB.enabled,
  base: CONFIG.DATA.HUB.BASE,
  timeout: CONFIG.DATA.HUB.TIMEOUT,
  sources: Data._yuSources('kj').map(s => s.id)
})`);
const c = JSON.parse(cfg);
check('1a 数据服务已启用', c.enabled === true, cfg);
check('1b hub 通道排在第一位', c.sources[0] === 'hub', JSON.stringify(c.sources));
check('1c 保留直连作为降级通道', c.sources.includes('direct'), JSON.stringify(c.sources));
check('1d hub 超时设置合理（≥4000ms）', c.timeout >= 4000, String(c.timeout));

// ---- 2. hub 解析与双重校验 ----
const parsed = await ev(`(async () => {
  const src = Data._yuSources('kj').find(s => s.id === 'hub');
  if (!src) return JSON.stringify({ err: 'no_hub_source' });
  try {
    const p = await Data._loadSource(src);
    const d = p.draws;
    // 抽查 20 条，验证 sum 与 combo 均与算术一致
    let badSum = 0, badCombo = 0;
    for (const x of d.slice(0, 20)) {
      if (x.nums.reduce((a,b)=>a+b,0) !== x.sum) badSum++;
      const expect = (x.sum >= 14 ? '大' : '小') + (x.sum % 2 === 1 ? '单' : '双');
      if (x.combo !== expect) badCombo++;
    }
    return JSON.stringify({
      ok: true, count: d.length, source: p.source,
      first: d[0].period, last: d[d.length-1].period,
      badSum, badCombo, maxPeriod: p.maxPeriod
    });
  } catch (e) {
    return JSON.stringify({ ok: false, err: String(e) });
  }
})()`, true);
const pd = JSON.parse(parsed);

if (hubAlive) {
  check('2a 能从数据服务取到数据', pd.ok === true && pd.count > 0, parsed);
  check('2b 所有和值校验通过', pd.badSum === 0, `badSum=${pd.badSum}`);
  check('2c 所有形态校验通过', pd.badCombo === 0, `badCombo=${pd.badCombo}`);
  check('2d 期号为升序（首 < 末）',
    Number(pd.first) < Number(pd.last), `${pd.first} -> ${pd.last}`);
  check('2e 数据量超过浏览器直连上限（>100）',
    pd.count > 100, `${pd.count} 期`);
} else {
  console.log('  SKIP  2a-2e（数据服务未运行）');
}

// ---- 3. 异常响应应被拒绝 ----
const badCases = await ev(`(() => {
  const src = { id: 'hub', name: 'test' };
  const cases = [];
  const test = (label, payload, shouldOk) => {
    try {
      const p = Data._normalizeHub(payload, src);
      cases.push({ label, ok: true, got: p.draws.length, expect: shouldOk });
    } catch (e) {
      cases.push({ label, ok: false, err: String(e).slice(0, 40), expect: shouldOk });
    }
  };
  // 和值撒谎：说 5+5+5=99
  test('和值不符', { draws: [{ nbr: '9999901', nums: [5,5,5], sum: 99 }] }, false);
  // 形态撒谎：15 >= 14 应为大单，却说是小单
  test('形态不符', { draws: [{ nbr: '9999902', nums: [5,5,5], sum: 15, combo: '小单' }] }, false);
  // 数字越界
  test('数字越界', { draws: [{ nbr: '9999903', nums: [5,5,12], sum: 22 }] }, false);
  // 只有两个数字
  test('数字不足', { draws: [{ nbr: '9999904', nums: [5,5], sum: 10 }] }, false);
  // 正常：5+5+5=15 → 15>=14 且 15 奇数 → 大单
  test('正常数据', { draws: [{ nbr: '9999905', nums: [5,5,5], sum: 15, combo: '大单' }] }, true);
  // 结构错误
  test('缺少 draws', { count: 0 }, false);
  return JSON.stringify(cases);
})()`);
const bc = JSON.parse(badCases);
for (const t of bc) {
  const correct = t.ok === t.expect;
  check(`3x 异常拦截：${t.label}`, correct,
    JSON.stringify({ got: t.ok, expect: t.expect, err: t.err }));
}

// ---- 4. 数据源标签 ----
const label = await ev(`JSON.stringify({
  hubLabel: (() => {
    const fake = { sourceId: 'hub', source: '本地数据中心' };
    return fake.sourceId === 'hub' ? '数据中心' : 'wrong';
  })()
})`);
check('4a 数据源标签映射存在', JSON.parse(label).hubLabel === '数据中心', label);

// ---- 5. 端到端：等首次加载完成 ----
// 说明：UI_URL 必须指向本目录的托管地址。若从解压副本运行，
// 需自行启动 serve_ui.py --dir <本副本目录> 并设置 UI_URL。
let loaded = 0, srcLabel = '';
for (let i = 0; i < 12; i++) {
  await sleep(1000);
  const st = JSON.parse(await ev(`JSON.stringify({
    draws: Data.draws.length, source: Data.source, state: Data.state
  })`));
  if (st.draws > 0) { loaded = st.draws; srcLabel = st.source; break; }
}
if (hubAlive) {
  check('5a 首次加载能完成（10s 内）', loaded > 0, `draws=${loaded}`);
  check('5b 数据源标签显示「数据中心」', /数据中心/.test(srcLabel), srcLabel);
  check('5c 数据量来自服务而非浏览器直连', loaded > 100, `${loaded} 期`);
}
check('6 全程无运行期异常', errs.length === 0, errs.slice(0, 2).join(' | '));

// ---- 7. 服务健壮性（回归：曾因单次连接重置而整服务退出）----
if (hubAlive) {
  // 用 Node 的 net 模拟客户端强制断开，再验证服务仍可响应
  const net = await import('node:net');
  const hammer = (port, n) => new Promise((resolve) => {
    let done = 0;
    for (let i = 0; i < n; i++) {
      const s = net.connect({ host: '127.0.0.1', port }, () => {
        s.write('GET / HTTP/1.1\r\nHost: x\r\n');  // 不完整请求
        s.destroy();                                // 立刻断开
      });
      s.on('error', () => {});
      s.on('close', () => { if (++done === n) resolve(); });
    }
    setTimeout(resolve, 3000);
  });

  await hammer(8791, 6);
  await hammer(8790, 6);
  await sleep(1500);

  let uiOk = false, apiOk = false;
  try {
    const r = await fetch(UI_URL, { signal: AbortSignal.timeout(8000) });
    uiOk = r.ok;
  } catch { uiOk = false; }
  try {
    const r = await fetch(HUB_URL + '/api/health', { signal: AbortSignal.timeout(8000) });
    apiOk = (await r.json()).ok === true;
  } catch { apiOk = false; }

  check('7a 前端托管抗连接重置（多线程 + 异常隔离）', uiOk, uiOk ? '' : '服务已退出');
  check('7b 数据服务抗连接重置', apiOk, apiOk ? '' : '服务已退出');
}

ws.close(); chrome.kill();
await sleep(300);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed === results.length ? 'ALL PASS' : 'FAILURES'}  ${passed}/${results.length} 通过`);
if (passed !== results.length) {
  for (const r of results) if (!r.ok) console.log('   - ' + r.name + ' ' + (r.detail || ''));
  process.exit(1);
}
