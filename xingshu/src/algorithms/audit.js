// 职责：算法全面审核——严格走步回测（predict-then-learn）、结构保护/退化/未来函数检查、
// QuantCore 赔率与 EV 独立枚举复核。纯计算、零 I/O（CLI 入口除外），供 API 与离线报告共用。
//
// 口径：
// - 评估期 i 只把 history[i-window, i) 交给 predict，绝不含当期及未来开奖；
// - 杀组命中 = kill !== 实际形态；双组命中 = 实际形态 ∈ pair；
// - 基线：固定杀大单（理论 76.9%）、固定双组小单+大双（理论 53.8%）；
// - 与基线的优劣用配对 McNemar 精确二项检验（同一批期号配对），并给出 Bonferroni 校正。
import { allAlgorithms, BASELINES, COMBOS } from "./registry.js";
import { GAMES, evalMarket, buildPlan } from "./engine.js";

export const GUARD_KILLS = ["大单", "小双"]; // 低概率形态，结构保护只许杀这两个
export const BASELINE_KILL = "大单";
export const BASELINE_PAIR = ["小单", "大双"];

// ---------- 统计工具 ----------
export function wilsonCI(hits, n, z = 1.959964) {
  if (!n) return [0, 0];
  const p = hits / n, d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

// 精确二项双侧 p 值：X~Bin(n, 0.5)，观测 min(b,c)
export function binomialExactP(b, c) {
  const n = b + c;
  if (!n) return 1;
  const k = Math.min(b, c);
  // 迭代递推概率质量，避免阶乘溢出
  let term = Math.pow(0.5, n), sum = term;
  for (let i = 1; i <= k; i++) {
    term *= (n - i + 1) / i;
    sum += term;
  }
  return Math.min(1, 2 * sum);
}

export function mcnemar(b, c) {
  // b = 算法命中且基线未命中，c = 算法未命中且基线命中
  const n = b + c;
  const chi2 = n ? ((Math.abs(b - c) - 1) ** 2) / n : 0; // 连续性校正
  return { b, c, discordant: n, chi2, pExact: binomialExactP(b, c) };
}

export function sourceOf(algo) {
  if (algo.id === "structural_baseline") return "分布基线（固定杀大单）";
  if (algo.id === "nql") return "NQL 在线学习（nova.js 自研）";
  if (algo.id === "sg3") return "SG-3 融合（nova.js，官方票缺席降级两票）";
  return "Orbit v8 原公式移植（orbit.js）";
}

// ---------- 单算法统计累加器 ----------
function newStats() {
  return {
    n: 0, killHits: 0, pairHits: 0, errors: 0, invalid: 0,
    guardKills: 0, killDist: {}, pairDist: {},
    killB: 0, killC: 0, pairB: 0, pairC: 0, // McNemar 不一致对（b=算法独中, c=基线独中）
  };
}
function observe(st, pred, actual) {
  st.n++;
  const killHit = pred.kill !== actual;
  const pairHit = Array.isArray(pred.pair) && pred.pair.includes(actual);
  if (killHit) st.killHits++;
  if (pairHit) st.pairHits++;
  if (GUARD_KILLS.includes(pred.kill)) st.guardKills++;
  st.killDist[pred.kill] = (st.killDist[pred.kill] || 0) + 1;
  for (const p of pred.pair || []) st.pairDist[p] = (st.pairDist[p] || 0) + 1;
  const baseKillHit = actual !== BASELINE_KILL;
  const basePairHit = BASELINE_PAIR.includes(actual);
  if (killHit && !baseKillHit) st.killB++; else if (!killHit && baseKillHit) st.killC++;
  if (pairHit && !basePairHit) st.pairB++; else if (!pairHit && basePairHit) st.pairC++;
}
function finalize(st, comparisons) {
  const rate = (h) => (st.n ? h / st.n : 0);
  const killRate = rate(st.killHits), pairRate = rate(st.pairHits);
  const km = mcnemar(st.killB, st.killC), pm = mcnemar(st.pairB, st.pairC);
  const killShares = Object.values(st.killDist).map((v) => (st.n ? v / st.n : 0));
  const maxKillShare = killShares.length ? Math.max(...killShares) : 0;
  return {
    n: st.n, errors: st.errors, invalid: st.invalid,
    killHits: st.killHits, killRate, killCI95: wilsonCI(st.killHits, st.n),
    killDiffVsBaseline: killRate - BASELINES.kill,
    pairHits: st.pairHits, pairRate, pairCI95: wilsonCI(st.pairHits, st.n),
    pairDiffVsBaseline: pairRate - BASELINES.pair,
    guardRate: rate(st.guardKills),
    killDist: st.killDist, pairDist: st.pairDist,
    distinctKills: Object.keys(st.killDist).length,
    maxKillShare,
    degenerate: Object.keys(st.killDist).length <= 1 || maxKillShare >= 0.99,
    mcnemarKill: { ...km, pBonferroni: Math.min(1, km.pExact * comparisons) },
    mcnemarPair: { ...pm, pBonferroni: Math.min(1, pm.pExact * comparisons) },
  };
}

// ---------- 未来函数 / 状态污染检查 ----------
// 在若干时点 t：
// 1) 截断不变性——把数据集在 t 处截断（删掉全部未来）后重取窗口，预测须不变；
// 2) 确定性/状态独立——中间插入其它窗口的调用后，同一窗口预测须不变；
// 3) 不修改入参——predict 前后窗口 JSON 须一致。
function lookaheadCheck(algo, history, window, checkpoints) {
  const same = (a, b) => a && b && a.kill === b.kill &&
    JSON.stringify([...(a.pair || [])].sort()) === JSON.stringify([...(b.pair || [])].sort());
  let truncationOk = true, deterministicOk = true, mutationOk = true, checked = 0;
  for (const i of checkpoints) {
    if (i < 1 || i >= history.length) continue;
    const win = history.slice(Math.max(0, i - window), i);
    const snapshot = JSON.stringify(win);
    let p1, p2, p3;
    try {
      p1 = algo.predict(structuredClone(win));
      // 截断数据集：未来全部删除后按同一规则取窗口
      const truncated = history.slice(0, i);
      p2 = algo.predict(truncated.slice(Math.max(0, i - window), i));
      // 状态污染探针：先喂一个完全不同的窗口，再重复原窗口
      algo.predict(history.slice(0, Math.min(window, history.length)));
      p3 = algo.predict(structuredClone(win));
    } catch { truncationOk = deterministicOk = false; continue; }
    checked++;
    if (!same(p1, p2)) truncationOk = false;
    if (!same(p1, p3)) deterministicOk = false;
    if (JSON.stringify(win) !== snapshot) mutationOk = false;
  }
  return { checkpoints: checked, truncationInvariant: truncationOk, deterministic: deterministicOk, noInputMutation: mutationOk };
}

// ---------- QuantCore 独立复核 ----------
// 独立实现结算规则（不复用 engine.hit/settle），枚举 1000 三元组与 engine 对账。
const SUM_SETS = {
  big: (s) => s >= 14, small: (s) => s <= 13, odd: (s) => s % 2 === 1, even: (s) => s % 2 === 0,
  small_odd: (s) => s <= 13 && s % 2 === 1, big_even: (s) => s >= 14 && s % 2 === 0,
  big_odd: (s) => s >= 14 && s % 2 === 1, small_even: (s) => s <= 13 && s % 2 === 0,
  edge: (s) => s <= 9 || s >= 18, big_edge: (s) => s >= 18, small_edge: (s) => s <= 9,
  middle: (s) => s >= 10 && s <= 17, sum_he: (s) => s === 9 || s === 18 || s === 27,
};
function independentHit(market, t) {
  const s = t[0] + t[1] + t[2];
  if (market.startsWith("num_")) return s === Number(market.slice(4));
  const sorted = [...t].sort((a, b) => a - b);
  if (market === "pair") return sorted[0] === sorted[1] || sorted[1] === sorted[2];
  if (market === "triple") return t[0] === t[1] && t[1] === t[2];
  if (market === "straight") return ["123","234","345","456","678","789"].includes(sorted.join(""));
  if (market === "dragon_tiger") return t[0] > t[2];
  if (market === "dragon_tiger_hu") return t[0] < t[2];
  if (market === "extreme") return s <= 5 || s >= 22;
  return SUM_SETS[market] ? SUM_SETS[market](s) : false;
}
function independentSettle(game, market, t) {
  const odds = game.odds[market];
  const win = independentHit(market, t);
  if (market === "dragon_tiger" || market === "dragon_tiger_hu") {
    if (t[0] === t[2]) return 0;
    return win ? odds - 1 : -1;
  }
  const inScope = ["big", "small", "odd", "even", "small_odd", "big_even", "big_odd", "small_even"].includes(market);
  if (inScope && game.trigger(t)) return win ? 0 : -1;
  return win ? odds - 1 : -1;
}

export function auditQuantCore(history = []) {
  const triples = [];
  for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) triples.push([a, b, c]);
  // 四形态理论概率（1000 与 999 条件口径）
  const comboCount = {}, comboCount999 = {};
  for (const t of triples) {
    const s = t[0] + t[1] + t[2];
    const combo = `${s >= 14 ? "大" : "小"}${s % 2 ? "单" : "双"}`;
    comboCount[combo] = (comboCount[combo] || 0) + 1;
    if (!(t[0] === 0 && t[1] === 0 && t[2] === 0)) comboCount999[combo] = (comboCount999[combo] || 0) + 1;
  }
  const games = {};
  for (const [key, game] of Object.entries(GAMES)) {
    const markets = [];
    let maxEvDiff = 0, mismatches = 0; const mismatchMarkets = [];
    for (const market of Object.keys(game.odds)) {
      const universe = market === "num_0" ? triples : triples.filter((t) => !(t[0] === 0 && t[1] === 0 && t[2] === 0));
      let ev = 0, w = 0, r = 0;
      for (const t of universe) {
        const mult = independentSettle(game, market, t);
        ev += mult;
        if (mult > 0) w++; else if (mult === 0) r++;
      }
      const mine = { ev: ev / universe.length, pWin: w / universe.length, pRefund: r / universe.length };
      const theirs = evalMarket(game, market);
      const diff = Math.abs(mine.ev - theirs.ev_per_unit);
      maxEvDiff = Math.max(maxEvDiff, diff);
      if (diff > 1e-12 || Math.abs(mine.pWin - theirs.p_win) > 1e-12) { mismatches++; mismatchMarkets.push({ market, engineEv: theirs.ev_per_unit, independentEv: mine.ev }); }
      markets.push({
        market, label: theirs.label, odds: game.odds[market],
        pWin: mine.pWin, pRefund: mine.pRefund, evPerUnit: mine.ev,
        fairOdds: theirs.fair_odds, kellyPct: theirs.kelly_pct, scale: theirs.scale,
      });
    }
    markets.sort((x, y) => y.evPerUnit - x.evPerUnit);
    games[key] = { title: game.title, markets, maxEvDiff, mismatches, mismatchMarkets };
  }
  // buildPlan 选注逻辑复核（用传入历史构造 db）
  let plan = null;
  if (history.length) {
    const db = Object.fromEntries(history.map((d) => [d.nbr, d]));
    const p = buildPlan(db, "pc28_high");
    plan = {
      action: p.action, exposure: p.exposure, exposurePct: p.exposure_pct,
      picks: p.picks.map((x) => ({
        market: x.market, label: x.label, odds: x.odds, evPerUnit: x.ev_per_unit,
        oosRoiPct: x.oos_roi_pct, oosBets: x.oos_bets, stake: x.stake,
      })),
      topTable: p.top_table.map((x) => ({
        market: x.market, label: x.label, odds: x.odds, evPerUnit: x.ev_per_unit,
        oosRoiPct: x.oos_roi_pct, oosBets: x.oos_bets, stake: x.stake, qualified: x.qualified,
      })),
      rules: {
        bankroll: 10000, minEdge: 0.02, kellyFraction: 0.25,
        stakeCap: "min(quarterKelly*bankroll, 2% bankroll=200, 300)",
        excluded: "num_*、extreme(未核实)、sum_he/dragon_tiger*(零和) 不参与选注",
        qualified: "EV>=2% 且 oosBets>=300 且 oosRoi>0 且 stake>0，取 EV 前 3",
        oosDefinition: "最近3000期中第1001期起逐期结算的平均收益（同一历史样本反复用于筛选，非真正样本外）",
      },
    };
  }
  return {
    comboProbability1000: Object.fromEntries(Object.entries(comboCount).map(([k, v]) => [k, v / 1000])),
    comboProbability999: Object.fromEntries(Object.entries(comboCount999).map(([k, v]) => [k, v / 999])),
    games, plan,
  };
}

// ---------- 主审核 ----------
export function runAudit(history, opts = {}) {
  const window = opts.window ?? 500;
  const evalLast = opts.evalLast ?? null; // null = 窗口之后全部评估
  const recentN = opts.recentN ?? 2000;
  const sorted = [...history].sort((a, b) => Number(a.nbr) - Number(b.nbr));
  const algosAll = allAlgorithms();
  const algos = opts.algorithmIds
    ? algosAll.filter((a) => opts.algorithmIds.includes(a.id))
    : algosAll;
  const comparisons = Math.max(1, algosAll.length - 1); // 与基线比较的算法数（Bonferroni 分母）
  const start = evalLast ? Math.max(window, sorted.length - evalLast) : window;
  const recentStart = Math.max(start, sorted.length - recentN);

  const acc = new Map(algos.map((a) => [a.id, { full: newStats(), recent: newStats() }]));
  for (let i = start; i < sorted.length; i++) {
    const win = sorted.slice(i - window, i); // 只含过去，predict-then-learn
    const actual = sorted[i].combo;
    for (const a of algos) {
      const st = acc.get(a.id);
      let pred;
      try { pred = a.predict(win); } catch { st.full.errors++; st.recent.errors += i >= recentStart ? 1 : 0; continue; }
      if (!pred || !COMBOS.includes(pred.kill) || !Array.isArray(pred.pair) ||
          pred.pair.length !== 2 || !pred.pair.every((c) => COMBOS.includes(c))) {
        st.full.invalid++; if (i >= recentStart) st.recent.invalid++;
        continue;
      }
      observe(st.full, pred, actual);
      if (i >= recentStart) observe(st.recent, pred, actual);
    }
  }

  const checkpoints = opts.checkpoints ?? [0.3, 0.5, 0.7, 0.9]
    .map((f) => Math.floor(sorted.length * f)).filter((i) => i >= window);
  const algorithms = algos.map((a) => ({
    id: a.id, name: a.name, group: a.group, tag: a.tag, desc: a.desc,
    source: sourceOf(a),
    ...finalize(acc.get(a.id).full, comparisons),
    recent: finalize(acc.get(a.id).recent, comparisons),
    lookahead: lookaheadCheck(a, sorted, window, checkpoints),
  }));

  return {
    generatedAt: new Date().toISOString(),
    data: {
      total: sorted.length,
      firstNbr: sorted[0]?.nbr ?? null, lastNbr: sorted.at(-1)?.nbr ?? null,
      window, evaluated: Math.max(0, sorted.length - start),
      evalFirstNbr: sorted[start]?.nbr ?? null,
      recentEvaluated: Math.max(0, sorted.length - recentStart),
    },
    baselines: { ...BASELINES, killPick: BASELINE_KILL, pairPick: BASELINE_PAIR },
    comparisons,
    algorithms,
    quantcore: opts.quantcore === false ? null : auditQuantCore(sorted),
    signals: {
      official: "pc28.help 官方预测无历史存档，无法回测；只能靠账本逐期实测（见 ledger）。",
      astradual: "AstraDual 直接转发 pc28.help sha/sz 双轨预测，无自有公式，无法独立回测；账本实测口径同官方。",
    },
  };
}

// ---------- CLI：node audit.js <db.json> [out.json] [id,id,...] ----------
import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fs = await import("node:fs");
  const [dbPath, outPath, ids] = process.argv.slice(2);
  const db = JSON.parse(fs.readFileSync(dbPath, "utf8"));
  const history = Object.values(db).sort((a, b) => Number(a.nbr) - Number(b.nbr));
  const t0 = Date.now();
  const result = runAudit(history, ids ? { algorithmIds: ids.split(",") } : {});
  const json = JSON.stringify(result, null, 1);
  if (outPath) fs.writeFileSync(outPath, json); else console.log(json);
  console.error(`audit done: ${result.algorithms.length} algos x ${result.data.evaluated} periods in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
