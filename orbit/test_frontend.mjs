// v7.2 前端回归测试（原生 CDP，无需 playwright 包）
// 用法：node test_frontend.mjs
// 覆盖：
//   1) 页面启动无 JS 异常
//   2) rawNums 修复：字符串 "1+2+3=6" 能解析、和值矛盾能被丢弃
//   3) _channelName(this.yuChannel) 修复：通道名可解析
//   4) MAX_HISTORY=3000 / SNAPSHOT_ENABLED 配置生效
//   5) conf-baseline 元素存在并可渲染结构基线对比
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(here, 'index.html')).href;
const PORT = 9333;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (!ok && detail ? ' — ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(CHROME)) {
  console.error('找不到 Chromium：' + CHROME + '\n可用 ORBIT_CHROME 环境变量指定。');
  process.exit(2);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-cdp-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--allow-file-access-from-files',
  'about:blank'
], { stdio: 'ignore' });

let ws = null;
let msgId = 0;
const pending = new Map();
const events = [];

function send(method, params = {}, sessionId) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      const j = await r.json();
      return j.webSocketDebuggerUrl;
    } catch { await sleep(150); }
  }
  throw new Error('CDP 未就绪');
}

const errors = [];

async function main() {
  const wsUrl = await connect();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(JSON.stringify(m.error)));
      else resolve(m.result);
      return;
    }
    events.push(m);
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails?.exception?.description || 'exception');
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('console: ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);

  await S('Runtime.enable');
  await S('Page.enable');
  await S('Network.enable');

  // 拦截所有非 file:// 请求，回本地 fixture
  await S('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  ws.addEventListener('message', async (e) => {
    const m = JSON.parse(e.data);
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = request.url;
    const S2 = (mm, pp) => send(mm, pp, m.sessionId || sessionId);
    const fulfill = (status, body, contentType = 'application/json') =>
      S2('Fetch.fulfillRequest', {
        requestId, responseCode: status,
        responseHeaders: [{ name: 'Content-Type', value: contentType },
                          { name: 'Access-Control-Allow-Origin', value: '*' }],
        body: Buffer.from(body, 'utf8').toString('base64')
      });
    if (u.startsWith('file://')) return S2('Fetch.continueRequest', { requestId });
    if (u.includes('/api/kj.json')) {
      return fulfill(200, JSON.stringify({
        data: { nbr: '9999999', number: '1+2+3=6', num: 6 },
        countdown: '02:40'
      }));
    }
    if (u.includes('/api/yl.json')) {
      return fulfill(200, JSON.stringify({ data: { '0': 3, '1': 17, '13': 5 } }));
    }
    return fulfill(404, '{}');
  });

  const loaded = new Promise((res) => {
    const h = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Page.loadEventFired') { ws.removeEventListener('message', h); res(); }
    };
    ws.addEventListener('message', h);
  });
  await S('Page.navigate', { url: PAGE });
  await loaded;
  await sleep(1500);

  const evalJs = async (expr) => {
    const r = await S('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };

  check('1 页面加载无 JS 异常', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- 2) rawNums 修复 ----
  const norm = await evalJs(`(() => {
    const src = { id: 't', name: 'test', parser: 'legacy' };
    const out = {};
    try {
      const good = Data._normalize({ data: [{ expect: '1000001', opencode: '1+2+3=6' }] }, src);
      out.good = good.draws.map(d => d.period);
      out.sumOk = good.draws[0].sum === 6 && good.draws[0].nums.join('') === '123';
    } catch (e) { out.goodErr = String(e); }
    // 和值矛盾（1+2+3=99）：修复后应被过滤干净，_normalize 因无有效数据而抛出「数据为空」。
    // 这就是校验真正生效的证据——原版因 raw 未定义，这条脏数据会被当成合法开奖收下。
    try {
      const bad = Data._normalize({ data: [{ expect: '1000002', opencode: '1+2+3=99' }] }, src);
      out.bad = bad.draws.map(d => d.period);
      out.badErr = null;
    } catch (e) { out.bad = []; out.badErr = String(e); }
    return out;
  })()`);
  check('2a 字符串形态和值自洽被接受', !norm.goodErr && (norm.good || []).includes('1000001'), JSON.stringify(norm));
  check('2b 字符串形态和值矛盾被丢弃（rawNums 修复生效）',
    norm.badErr != null && norm.bad.length === 0, JSON.stringify(norm));
  check('2c nums/sum 解析正确', norm.sumOk === true, String(norm.sumOk));

  // ---- 3) _channelName 修复 ----
  // file:// 下按设计不产生中继通道（RELAY='same' 需要 http(s) 源），
  // 因此临时把 RELAY 指向绝对地址来构造中继通道，再验证名字能不能按 id 解析。
  const ch = await evalJs(`(() => {
    const out = { before: Data._yuSources('kj').map(s => s.id) };
    const saved = CONFIG.DATA.YU28.RELAY;
    CONFIG.DATA.YU28.RELAY = 'https://relay.example.com';
    try {
      out.after = Data._yuSources('kj').map(s => s.id);
      out.relayName = Data._channelName('relay');
      out.directName = Data._channelName('direct');
      // 对照组：旧的调用方式（不传 id）拿不到名字
      out.legacyCall = Data._channelName();
    } finally {
      CONFIG.DATA.YU28.RELAY = saved;
    }
    return out;
  })()`);
  check('3a 中继通道存在时名字可解析（修复点）',
    (ch.after || []).includes('relay') && ch.relayName === '中继', JSON.stringify(ch));
  check('3b direct 通道名为「直连 yu28」', ch.directName === '直连 yu28', JSON.stringify(ch.legacyCall));
  check('3c 旧写法 _channelName() 取不到名字（说明必须传 id）',
    ch.legacyCall === '' || ch.legacyCall == null, String(ch.legacyCall));

  // ---- 4) 配置 ----
  const cfg = await evalJs(`({ max: CONFIG.DATA.MAX_HISTORY, snap: CONFIG.DATA.SNAPSHOT_ENABLED })`);
  check('4a MAX_HISTORY=3000', cfg.max === 3000, String(cfg.max));
  check('4b SNAPSHOT_ENABLED=true', cfg.snap === true, String(cfg.snap));

  // ---- 5) conf-baseline ----
  const base = await evalJs(`(() => {
    const el = document.getElementById('conf-baseline');
    return { exists: !!el, text: el ? el.textContent : null };
  })()`);
  check('5a conf-baseline 元素存在', base.exists, JSON.stringify(base));

  const rendered = await evalJs(`(() => {
    const mk = (p, n) => { const s = n.reduce((a,b)=>a+b,0);
      return { period: String(p), nums: n, sum: s, combo: Utils.judgeSizeOdd(s), opentime: '', opentimeStamp: 0 }; };
    Data.draws = [mk(1,[1,2,3]),mk(2,[4,5,6]),mk(3,[7,8,9]),mk(4,[0,1,2]),mk(5,[3,4,5]),mk(6,[6,7,8])];
    try { UI.renderPrediction(); } catch (e) { return { err: String(e) }; }
    const el = document.getElementById('conf-baseline');
    const head = document.querySelector('#conf-wrap .conf-head span');
    return { text: el ? el.textContent : null, headLabel: head ? head.textContent : null };
  })()`);
  // v7.3 文案：把 76.9% 明确标为「结构基线命中」，并说明与倾向强度无关
  check('5b 基线文案点明「结构基线命中 76.9%」',
    !rendered.err && /结构基线命中\s*76\.9%/.test(rendered.text || ''), JSON.stringify(rendered));
  check('5c 自评分已正名为「择杀倾向」',
    /择杀倾向/.test(rendered.headLabel || ''), JSON.stringify(rendered.headLabel));

  // ---- 追加：确认修复后没有引入新的运行期报错 ----
  check('6 全程无新增运行期异常', errors.length === 0, errors.slice(0, 3).join(' | '));
}

try {
  await main();
} catch (e) {
  console.error('测试执行失败：' + e.message);
  results.push({ name: 'harness', ok: false, detail: e.message });
} finally {
  try { ws && ws.close(); } catch {}
  chrome.kill();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed === results.length ? 'ALL PASS' : 'FAILURES'}  ${passed}/${results.length} 通过`);
if (passed !== results.length) {
  for (const r of results) if (!r.ok) console.log('   - ' + r.name + ' ' + (r.detail || ''));
  process.exit(1);
}
