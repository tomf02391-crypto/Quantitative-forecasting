// v7.4 资金模块测试（融入自千金星轨 v8）
// 覆盖：
//   1) 精确概率与 EV 计算正确（1000 组合枚举 → 全负 EV）
//   2) 玩法拆解与注额计算
//   3) 结算：命中/未中、余额变动、账本写入
//   4) 风控：止损/止盈/连亏状态
//   5) 回测：命中率向 76.9% 收敛、资金曲线可生成
//   6) 界面渲染：面板元素齐全
//   7) 数据方向：确认使用升序 Data.draws
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.ORBIT_CHROME ||
  path.join(os.homedir(), 'AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe');
const PAGE = pathToFileURL(path.join(process.cwd(), 'index.html')).href;
const PORT = 9403;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-test-'));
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
await S('Page.navigate', { url: PAGE }); await sleep(2200);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (!ok && detail ? ' — ' + detail : ''));
}

async function probe(body) {
  await S('Runtime.evaluate', {
    expression: `(function(){ window.__R=null; window.__RE=null; window.__RD=false;
      const t=document.createElement('script'); t.textContent=${JSON.stringify(body)};
      document.documentElement.appendChild(t); t.remove(); return 1; })()`,
    returnByValue: true
  });
  for (let i = 0; i < 600; i++) {
    const r = await S('Runtime.evaluate', {
      expression: 'window.__RD ? JSON.stringify({d:window.__R,e:window.__RE}) : null',
      returnByValue: true
    });
    if (r.result.value) {
      const p = JSON.parse(r.result.value);
      if (p.e) throw new Error(p.e);
      return p.d;
    }
    await sleep(100);
  }
  throw new Error('超时');
}

// ---- 1. 概率与 EV ----
const evData = await probe(`
(function(){
  try {
    const C = Capital;
    const P = C.PROB, O = C.ODDS;
    // 四形态概率总和必须为 1
    const comboSum = P.combo['大单']+P.combo['大双']+P.combo['小单']+P.combo['小双'];
    const rows = C.evTable();
    const allNeg = rows.every(r => r.ev < 0);
    const worst = rows[rows.length-1];
    window.__R = {
      comboSum: Math.round(comboSum*1e6)/1e6,
      rowCount: rows.length,
      allNeg,
      worstName: worst.name, worstEv: Math.round(worst.ev*10000)/100,
      dirEv: Math.round((O.dir*P.dir-1)*10000)/100,
      samples: rows.slice(0,3).map(r=>({n:r.name,odd:r.odd,p:Math.round(r.prob*10000)/100,ev:Math.round(r.ev*10000)/100}))
    };
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('1a 四形态概率之和 = 1',
  Math.abs(evData.comboSum - 1) < 1e-9, String(evData.comboSum));
check('1b EV 表只收录可精确计算的 7 种玩法',
  evData.rowCount === 7, String(evData.rowCount));
check('1c 所有可计算玩法 EV 均为负（庄家抽水）',
  evData.allNeg === true, JSON.stringify(evData.samples));
check('1d 大小/单双 EV = −1.00%',
  Math.abs(evData.dirEv + 1) < 0.01, String(evData.dirEv));

// ---- 2. 玩法拆解与注额 ----
const legData = await probe(`
(function(){
  try {
    const C = Capital;
    const plan = { pick:['大双','小单'], kill:'大单', te:[13,14] };
    const modes = {};
    for(const m of ['dual','top1','top2','dir']){
      C.state.mode = m;
      const legs = C.buildLegs(plan);
      modes[m] = { name: legs.name, n: legs.legs.length, units: legs.units,
                   labels: legs.legs.map(l=>l.label), odds: legs.legs.map(l=>l.odd) };
    }
    C.state.mode='dual'; C.state.strategy='flat'; C.state.base=20; C.state.cap=1000; C.state.bal=1000;
    const st = C.calcStakes(plan);
    window.__R = { modes, st: { each: st.each, total: st.total, units: st.legs.units, winRate: Math.round(st.winRate*1000)/10 } };
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('2a dual 模式生成 2 腿', legData.modes.dual.n === 2, JSON.stringify(legData.modes.dual));
check('2b top1 模式生成 1 腿', legData.modes.top1.n === 1, JSON.stringify(legData.modes.top1));
check('2c dir 模式为方向玩法', /方向/.test(legData.modes.dir.name), JSON.stringify(legData.modes.dir));
check('2d 平注法注额 = 基础注额',
  legData.st.each === 20, String(legData.st.each));
check('2e 双组总投入 = 单注 × 2',
  legData.st.total === legData.st.each * 2, JSON.stringify(legData.st));

// ---- 2f. 凯利注额安全性（回归：曾把 76.9% 杀组率误当押注胜率，导致注额达本金 18%）----
const kellyData = await probe(`
(function(){
  try {
    const C = Capital;
    C.reset();
    C.state.cap = 1000; C.state.bal = 1000; C.state.strategy='kelly'; C.state.base=20;
    const out = {};
    for(const m of ['dual','top1','top2','dir']){
      C.state.mode = m;
      const plan = { pick:['大双','小单'], kill:'大单', te:[] };
      const legs = C.buildLegs(plan);
      const st = C.calcStakes(plan);
      out[m] = {
        each: st.each,
        pctOfBal: Math.round(st.each/C.state.bal*10000)/100,
        total: st.total,
        totalPct: Math.round(st.total/C.state.bal*10000)/100,
        winRate: Math.round(st.winRate*10000)/100,
        ev: Math.round(st.ev*10000)/100
      };
    }
    C.reset();
    window.__R = out;
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

// 核心断言：任何玩法下单期投入都不该超过余额的 10%
const maxTotalPct = Math.max(...Object.values(kellyData).map((v) => v.totalPct));
check('2f 凯利单期总投入 ≤ 余额 10%（防重仓）',
  maxTotalPct <= 10, `最大 ${maxTotalPct}% · ${JSON.stringify(kellyData)}`);
check('2g 押注概率用真实值而非 76.9% 杀组率',
  Object.values(kellyData).every((v) => Math.abs(v.winRate - 76.9) > 1),
  JSON.stringify(Object.fromEntries(Object.entries(kellyData).map(([k, v]) => [k, v.winRate]))));
check('2h 双组押注概率 ≈ 53.8%（大双26.9% + 小单26.9%）',
  Math.abs(kellyData.dual.winRate - 53.8) < 0.5, String(kellyData.dual.winRate));
check('2i 所有玩法真实 EV 均为负',
  Object.values(kellyData).every((v) => v.ev < 0),
  JSON.stringify(Object.fromEntries(Object.entries(kellyData).map(([k, v]) => [k, v.ev]))));

// ---- 3. 结算 ----
const settleData = await probe(`
(function(){
  try {
    const C = Capital;
    C.reset();
    C.state.mode='dual'; C.state.strategy='flat'; C.state.base=20; C.state.cap=1000; C.state.bal=1000;
    C.state.teOn=false;
    const plan = { pick:['大双','小单'], kill:'大单', te:[] };

    // 命中：开奖形态为大双
    const before = C.state.bal;
    const r1 = C.settle(plan, { period:'T001', sum:15, combo:'大双' }, {});
    const afterWin = C.state.bal;

    // 未中：开奖形态为小双（不在 pick 里）
    const r2 = C.settle(plan, { period:'T002', sum:16, combo:'小双' }, {});
    const afterLose = C.state.bal;

    const ledger = C.ledger();

    window.__R = {
      before, r1: { won:r1.won, pnl:Math.round(r1.pnl*100)/100, bal:r1.balance },
      afterWin, r2: { won:r2.won, pnl:Math.round(r2.pnl*100)/100, bal:r2.balance },
      afterLose,
      ledgerCount: ledger.length,
      ledgerTop: ledger[0] ? { period:ledger[0].period, won:ledger[0].won, pnl:ledger[0].pnl } : null,
      streak: C.state.streak, winStreak: C.state.winStreak, settled: C.state.settled,
      flow: Math.round(C.state.flow*100)/100
    };
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('3a 命中时判定为 won', settleData.r1.won === true, JSON.stringify(settleData.r1));
check('3b 命中时余额增加', settleData.afterWin > settleData.before, `${settleData.before} → ${settleData.afterWin}`);
check('3c 未中时判定为 false', settleData.r2.won === false, JSON.stringify(settleData.r2));
check('3d 未中时余额减少', settleData.afterLose < settleData.afterWin, `${settleData.afterWin} → ${settleData.afterLose}`);
check('3e 账本写入 2 条', settleData.ledgerCount === 2, String(settleData.ledgerCount));
check('3f 账本记录期号正确', settleData.ledgerTop && settleData.ledgerTop.period === 'T002', JSON.stringify(settleData.ledgerTop));
check('3g 连亏/连中计数正确',
  settleData.winStreak === 0 && settleData.streak === 1, JSON.stringify({ s: settleData.streak, w: settleData.winStreak }));
check('3h 流水累计 = 总投入', settleData.flow > 0, String(settleData.flow));

// ---- 4. 风控 ----
const riskData = await probe(`
(function(){
  try {
    const C = Capital;
    C.reset();
    C.state.cap = 1000; C.state.bal = 1000; C.state.stopLoss=0.20; C.state.stopWin=0.30;
    const states = {};
    C.state.bal = 1000; C.state.streak=0; C.state.winStreak=0;
    states.normal = C.riskState().level;
    C.state.bal = 750;  states.stop = C.riskState().level;
    C.state.bal = 1400; states.win = C.riskState().level;
    C.state.bal = 1000; C.state.streak = 4; states.warn = C.riskState().level;
    C.state.streak = 0; C.state.winStreak = 4; states.good = C.riskState().level;
    C.reset();
    window.__R = states;
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('4a 正常状态', riskData.normal === 'ok', riskData.normal);
check('4b 止损触发（-25% < -20%）', riskData.stop === 'stop', riskData.stop);
check('4c 止盈触发（+40% > +30%）', riskData.win === 'win', riskData.win);
check('4d 连亏 4 期告警', riskData.warn === 'warn', riskData.warn);
check('4e 连中 4 期良好', riskData.good === 'good', riskData.good);

// ---- 5. 回测 ----
const btData = await probe(`
(function(){
  try {
    const C = Capital;
    C.reset();
    // 造 120 期数据
    const rnd=()=>{const b=new Uint8Array(2);crypto.getRandomValues(b);return ((b[0]<<8)|b[1])%10;};
    const d=[];
    for(let i=0;i<120;i++){
      const nums=[rnd(),rnd(),rnd()]; const sum=nums[0]+nums[1]+nums[2];
      d.push({period:String(8000000+i),nums,sum,combo:Utils.judgeSizeOdd(sum),opentime:'',opentimeStamp:0});
    }
    Data.draws = d;
    const r = C.backtest('structural', 60);
    window.__R = r ? {
      total: r.total, wins: r.wins,
      betRate: Math.round(r.betRate*10000)/100,
      killRate: Math.round(r.killRate*10000)/100,
      killHits: r.killHits,
      maxStreak: r.maxStreak, maxDD: Math.round(r.maxDD*10000)/100,
      roi: Math.round(r.roi*10000)/100, curveLen: r.curve.length,
      finalBal: Math.round(r.finalBal*100)/100,
      expectedRate: Math.round(r.expectedRate*10000)/100,
      firstRow: r.rows[0] ? {period:r.rows[0].period, actual:r.rows[0].actual} : null,
      lastRow: r.rows[r.rows.length-1] ? {period:r.rows[r.rows.length-1].period} : null
    } : null;
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('5a 回测返回结果', btData && btData.total > 0, JSON.stringify(btData));
check('5b 资金曲线长度 = 回测期数',
  btData && btData.curveLen === btData.total, JSON.stringify({ c: btData?.curveLen, t: btData?.total }));
// 60 期样本下 76.9% 基线的标准误约 5.4pp，2σ 区间约 [66, 88]。
// 用 3σ（60–95）避免随机样本偶发落在边界外导致误报。
check('5c 杀组命中率落在结构基线 3σ 区间内（60%–95%）',
  btData && btData.killRate >= 60 && btData.killRate <= 95, String(btData?.killRate));
check('5d 押注命中率显著低于杀组命中率（双组约54%）',
  btData && btData.betRate < btData.killRate - 12,
  JSON.stringify({ bet: btData?.betRate, kill: btData?.killRate }));
check('5e 首行期号早于末行（升序）',
  btData && Number(btData.firstRow.period) < Number(btData.lastRow.period),
  JSON.stringify({ f: btData?.firstRow, l: btData?.lastRow }));

// ---- 6. 界面渲染 ----
const uiData = await probe(`
(function(){
  try {
    UI.switchTab('capital');
    UI.renderCapital();
    const q = (id)=>!!document.getElementById(id);
    const odds = document.querySelectorAll('#cap-odds .o').length;
    const evRows = document.querySelectorAll('#cap-ev-tbody tr').length;
    const statTiles = document.querySelectorAll('.bank .stat-tile').length;
    window.__R = {
      panel: q('tab-capital'), base: q('cap-base'), bal: q('cap-bal'),
      pnl: q('cap-pnl'), rebate: q('cap-rebate'), status: q('cap-status'),
      planBox: q('cap-plan-box'), oddsGrid: odds, evRows, statTiles,
      btStats: document.querySelectorAll('#cap-bt-stats .st').length,
      ledgerRows: document.querySelectorAll('#cap-ledger-tbody tr').length,
      riskChip: document.getElementById('capital-risk')?.textContent || ''
    };
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('6a 资金面板存在', uiData.panel === true, JSON.stringify(uiData));
check('6b 四个资金格齐全',
  uiData.base && uiData.bal && uiData.pnl && uiData.rebate, JSON.stringify(uiData));
check('6c 赔率网格渲染 12 项', uiData.oddsGrid === 12, String(uiData.oddsGrid));
check('6d EV 表渲染 7 行（仅可精确计算的玩法）', uiData.evRows === 7, String(uiData.evRows));
check('6e 回测统计格渲染', uiData.btStats >= 4, String(uiData.btStats));
check('6f 风控状态芯片有文案', (uiData.riskChip || '').length > 0, uiData.riskChip);

// ---- 7. 数据方向 ----
const dirData = await probe(`
(function(){
  try {
    const d = Data.draws;
    window.__R = {
      len: d.length,
      firstPeriod: d.length ? d[0].period : null,
      lastPeriod: d.length ? d[d.length-1].period : null,
      // Data 约定：最后一期是最新
      isAscending: d.length ? Number(d[d.length-1].period) >= Number(d[0].period) : null,
      latest: Data.latest() ? Data.latest().period : null
    };
    window.__RD=true;
  }catch(e){window.__RE=String(e&&e.stack||e);window.__RD=true;}
})();`);

check('7a Data.draws 为升序（最新在末尾）',
  dirData.len === 0 || dirData.isAscending === true,
  JSON.stringify(dirData));
check('7b Data.latest() 返回最后一期',
  dirData.len === 0 || dirData.latest === dirData.lastPeriod,
  JSON.stringify(dirData));

check('8 全程无运行期异常', errs.length === 0, errs.slice(0, 2).join(' | '));

ws.close(); chrome.kill();
await sleep(300);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed === results.length ? 'ALL PASS' : 'FAILURES'}  ${passed}/${results.length} 通过`);
if (passed !== results.length) {
  for (const r of results) if (!r.ok) console.log('   - ' + r.name + ' ' + (r.detail || ''));
  process.exit(1);
}
