// backtest.js — NQL / SG-3 严格走步（walk-forward）回测
// 用法: node backtest.js [--json]
//
// 口径（立规矩，勿改口径凑数字）:
// - 按期号升序逐期评估；预测第 i 期时，模型只能用第 i 期之前的数据。
// - 特征窗口与生产代码一致：最近 60 期（nova.js novaReport/sgReport 的窗口），
//   past[0] 为最近一期（倒序），元素适配为 { combination }。
// - 前 40 期为热身（与生产训练起点 i=40 一致）：只 learn，不计入评估。
// - 每期先 predict 计分，再 learn 实际结果（在线更新，无未来信息泄漏）。
// - 学习率用生产默认值（NQL lr=0.02，SG-3 kill 模型 lr=0.08），不做参数搜索。
// - SG-3 降级口径：无官方杀组历史（pc28.help 仅最近 100 期），
//   killPredict 传 officialKill=null、officialRate=null，官方票权重恒为 0，
//   即只回测「NQL 概率 + 专用杀组模型」两票融合；完整三票无法用现有数据回测。
//
// 基准（重要）：四组合理论概率并不均匀。三个 0-9 均匀数字求和：
//   小单 26.9% / 大双 26.9% / 小双 23.1% / 大单 23.1%
// 因此固定杀最稀有组合（小双或大单）的期望命中 = 76.9%，不是 75%；
// 固定双组 小单+大双 的期望命中 = 53.8%，不是 50%。
// 75%/50% 只是「均匀随机选组」的期望。本脚本两个基准都报。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  newLearner, learn, predict,
  newKillModel, killLearn, killPredict,
} from "./nova.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GROUPS = ["小单", "小双", "大单", "大双"];
const THEORY = { "小单": 0.269, "大双": 0.269, "小双": 0.231, "大单": 0.231 };
const WARMUP = 40;
const WINDOW = 60;

// ---------- 数据 ----------
function loadRows() {
  const db = JSON.parse(fs.readFileSync(path.join(HERE, "site", "db.json"), "utf8"));
  const rows = Object.values(db)
    .filter(r => GROUPS.includes(r.combo))
    .sort((a, b) => Number(a.nbr) - Number(b.nbr))
    .map(r => ({ nbr: Number(r.nbr), combination: r.combo, time: r.time }));
  return rows;
}

// ---------- 统计 ----------
function wilson(hits, n, z = 1.959964) {
  if (!n) return [0, 0];
  const p = hits / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const m = (z / d) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, c - m), Math.min(1, c + m)];
}
// 标准正态 CDF（Abramowitz-Stegun erf 近似）
function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-x * x / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}
function zTest(hits, n, p0) {
  if (!n) return { z: 0, pTwo: 1 };
  const p = hits / n;
  const z = (p - p0) / Math.sqrt(p0 * (1 - p0) / n);
  return { z, pTwo: 2 * (1 - normCdf(Math.abs(z))) };
}
function summarize(records, p0) {
  const n = records.length;
  const hits = records.reduce((s, r) => s + (r ? 1 : 0), 0);
  const [lo, hi] = wilson(hits, n);
  const { z, pTwo } = zTest(hits, n, p0);
  return { n, hits, rate: n ? hits / n : 0, lo, hi, z, pTwo };
}
// 固定种子 PRNG（mulberry32），随机基线可复现
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 走步回测 ----------
function runBacktest(rows) {
  const L = newLearner();
  const M = newKillModel();
  // 每个策略一条逐期命中记录（true/false），评估期对齐
  const killRec = {}, doubleRec = {};
  const strategies = [
    "NQL", "SG-3(降级两票)",
    "固定杀小单", "固定杀大单", "轮换杀组", "杀上一期", "近60最少频杀组",
  ];
  const doubleStrategies = [
    "NQL", "SG-3(降级两票)",
    "固定小单+大双", "轮换双组", "近60最高频前二",
  ];
  for (const s of strategies) killRec[s] = [];
  for (const s of doubleStrategies) doubleRec[s] = [];
  const killChoice = { "NQL": {}, "SG-3(降级两票)": {} };
  let brierNql = 0, brierTheory = 0, logNql = 0, logTheory = 0, scored = 0;
  const PAIRS = [["小单", "小双"], ["大单", "大双"], ["小单", "大单"], ["小双", "大双"], ["小单", "大双"], ["小双", "大单"]];

  for (let i = 0; i < rows.length; i++) {
    const actual = rows[i].combination;
    const past = rows.slice(Math.max(0, i - WINDOW), i).reverse(); // past[0]=最近一期
    if (i >= WARMUP) {
      const nql = predict(L, past);
      const sg = killPredict(L, M, past, null, null); // 降级：无官方历史，官方票权重=0
      killRec["NQL"].push(nql.kill !== actual);
      killRec["SG-3(降级两票)"].push(sg.kill !== actual);
      doubleRec["NQL"].push(nql.double.includes(actual));
      doubleRec["SG-3(降级两票)"].push(sg.double.includes(actual));
      killChoice["NQL"][nql.kill] = (killChoice["NQL"][nql.kill] || 0) + 1;
      killChoice["SG-3(降级两票)"][sg.kill] = (killChoice["SG-3(降级两票)"][sg.kill] || 0) + 1;

      // 基线策略（同样只用过去数据）
      const idx = i - WARMUP;
      killRec["固定杀小单"].push(actual !== "小单");
      killRec["固定杀大单"].push(actual !== "大单");
      killRec["轮换杀组"].push(actual !== GROUPS[idx % 4]);
      killRec["杀上一期"].push(actual !== rows[i - 1].combination);
      const cnt = {}; for (const g of GROUPS) cnt[g] = 0;
      for (const r of past) cnt[r.combination]++;
      const byCntAsc = [...GROUPS].sort((a, b) => cnt[a] - cnt[b]);
      killRec["近60最少频杀组"].push(actual !== byCntAsc[0]);
      doubleRec["固定小单+大双"].push(actual === "小单" || actual === "大双");
      doubleRec["轮换双组"].push(PAIRS[idx % 6].includes(actual));
      doubleRec["近60最高频前二"].push(byCntAsc.slice(2).includes(actual));

      // 概率校准：Brier / 对数损失 vs 理论先验
      for (const g of GROUPS) {
        const y = g === actual ? 1 : 0;
        const pn = Math.min(0.999, Math.max(0.001, nql.probs[g] / 100));
        brierNql += (pn - y) ** 2;
        brierTheory += (THEORY[g] - y) ** 2;
        if (y) { logNql += -Math.log(pn); logTheory += -Math.log(THEORY[g]); }
      }
      scored++;
    }
    // 计分后再学习本期（严格走步）
    if (past.length) { learn(L, past, actual); killLearn(M, past, actual); }
  }
  return { killRec, doubleRec, killChoice, scored,
    brierNql: brierNql / scored, brierTheory: brierTheory / scored,
    logNql: logNql / scored, logTheory: logTheory / scored };
}

// 随机基线模拟：均匀随机选杀组/双组，命中率分布（对照真实结果落在分布何处）
function randomBaseline(rows, evalStart, sims = 10000) {
  const actuals = rows.slice(evalStart).map(r => r.combination);
  const rand = rng(20270101);
  const killRates = [], doubleRates = [];
  for (let s = 0; s < sims; s++) {
    let kh = 0, dh = 0;
    for (const a of actuals) {
      if (GROUPS[Math.floor(rand() * 4)] !== a) kh++;
      const i1 = Math.floor(rand() * 4);
      let i2 = Math.floor(rand() * 3); if (i2 >= i1) i2++;
      if (GROUPS[i1] === a || GROUPS[i2] === a) dh++;
    }
    killRates.push(kh / actuals.length);
    doubleRates.push(dh / actuals.length);
  }
  const q = (arr, p) => [...arr].sort((a, b) => a - b)[Math.floor(p * arr.length)];
  return {
    sims,
    kill: { mean: killRates.reduce((a, b) => a + b, 0) / sims, p2_5: q(killRates, 0.025), p97_5: q(killRates, 0.975) },
    double: { mean: doubleRates.reduce((a, b) => a + b, 0) / sims, p2_5: q(doubleRates, 0.025), p97_5: q(doubleRates, 0.975) },
  };
}

// ---------- 报告 ----------
const pct = x => (x * 100).toFixed(2) + "%";
const fmtP = p => p < 0.001 ? p.toExponential(1) : p.toFixed(3);

function table(title, recs, p0Naive, p0Theory) {
  const lines = [`\n## ${title}（n=${recs[Object.keys(recs)[0]].length}）`,
    `策略 | 命中 | 命中率 | 95%CI(Wilson) | vs ${pct(p0Naive)} z / p | vs 理论最优 ${pct(p0Theory)} z / p`,
    "---|---|---|---|---|---"];
  const out = {};
  for (const [name, rec] of Object.entries(recs)) {
    const s = summarize(rec, p0Naive);
    const st = summarize(rec, p0Theory);
    out[name] = { ...s, zTheory: st.z, pTheory: st.pTwo };
    lines.push(`${name} | ${s.hits}/${s.n} | ${pct(s.rate)} | [${pct(s.lo)}, ${pct(s.hi)}] | ${s.z >= 0 ? "+" : ""}${s.z.toFixed(2)} / ${fmtP(s.pTwo)} | ${st.z >= 0 ? "+" : ""}${st.z.toFixed(2)} / ${fmtP(st.pTwo)}`);
  }
  return { text: lines.join("\n"), data: out };
}

function segmentTable(killRec, doubleRec) {
  const n = killRec["NQL"].length;
  const segs = [
    ["前半段", 0, Math.floor(n / 2)],
    ["后半段", Math.floor(n / 2), n],
    ["最近1000期", n - 1000, n],
  ];
  const lines = ["\n## 分段（杀组 / 双组命中率）",
    "分段 | n | NQL杀 | SG-3杀 | 固定杀大单 | NQL双 | SG-3双 | 固定小单+大双",
    "---|---|---|---|---|---|---|---"];
  const data = {};
  for (const [label, a, b] of segs) {
    const r = (rec) => summarize(rec.slice(a, b), 0.75);
    const row = {
      n: b - a,
      nqlKill: r(killRec["NQL"]), sgKill: r(killRec["SG-3(降级两票)"]), fixedKill: r(killRec["固定杀大单"]),
      nqlDouble: summarize(doubleRec["NQL"].slice(a, b), 0.5),
      sgDouble: summarize(doubleRec["SG-3(降级两票)"].slice(a, b), 0.5),
      fixedDouble: summarize(doubleRec["固定小单+大双"].slice(a, b), 0.5),
    };
    data[label] = row;
    lines.push(`${label} | ${row.n} | ${pct(row.nqlKill.rate)} | ${pct(row.sgKill.rate)} | ${pct(row.fixedKill.rate)} | ${pct(row.nqlDouble.rate)} | ${pct(row.sgDouble.rate)} | ${pct(row.fixedDouble.rate)}`);
  }
  return { text: lines.join("\n"), data };
}

function main() {
  const rows = loadRows();
  const span = rows[rows.length - 1].nbr - rows[0].nbr + 1;
  const res = runBacktest(rows);
  const rand = randomBaseline(rows, WARMUP);

  const dist = {}; for (const g of GROUPS) dist[g] = 0;
  for (const r of rows) dist[r.combination]++;

  const kill = table("杀组（预测不会出的组合，命中=实际≠杀组）", res.killRec, 0.75, 0.769);
  const dbl = table("双组（前二，命中=实际∈双组）", res.doubleRec, 0.50, 0.538);
  const seg = segmentTable(res.killRec, res.doubleRec);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({
      rows: rows.length, first: rows[0], last: rows[rows.length - 1],
      missing: span - rows.length, dist, evalN: res.scored,
      kill: kill.data, double: dbl.data, segments: seg.data,
      killChoice: res.killChoice, random: rand,
      calibration: { brierNql: res.brierNql, brierTheory: res.brierTheory, logNql: res.logNql, logTheory: res.logTheory },
    }, null, 1));
    return;
  }

  console.log(`# NQL / SG-3 走步回测`);
  console.log(`数据: site/db.json 共 ${rows.length} 期，期号 ${rows[0].nbr} ~ ${rows[rows.length - 1].nbr}` +
    `（${rows[0].time} ~ ${rows[rows.length - 1].time}），缺期 ${span - rows.length} 期`);
  console.log(`组合分布: ` + GROUPS.map(g => `${g} ${dist[g]} (${pct(dist[g] / rows.length)}, 理论 ${pct(THEORY[g])})`).join(" · "));
  console.log(`口径: 热身 ${WARMUP} 期只训练不评估，评估 ${res.scored} 期；窗口 ${WINDOW} 期；先预测计分再学习；SG-3 为降级两票（无官方历史）`);
  console.log(kill.text);
  console.log(dbl.text);
  console.log(seg.text);
  console.log(`\n## 随机基线模拟（${rand.sims} 次，均匀随机选组，固定种子可复现）`);
  console.log(`随机杀组命中率: 均值 ${pct(rand.kill.mean)}，95% 区间 [${pct(rand.kill.p2_5)}, ${pct(rand.kill.p97_5)}]`);
  console.log(`随机双组命中率: 均值 ${pct(rand.double.mean)}，95% 区间 [${pct(rand.double.p2_5)}, ${pct(rand.double.p97_5)}]`);
  console.log(`\n## 杀组选择分布（评估期）`);
  for (const [m, c] of Object.entries(res.killChoice))
    console.log(`${m}: ` + GROUPS.map(g => `${g} ${c[g] || 0} (${pct((c[g] || 0) / res.scored)})`).join(" · "));
  // 配对比较（McNemar）：模型 vs 固定最优基线，逐期同题对比
  const mcnemar = (a, b) => {
    let ab = 0, ba = 0;
    for (let i = 0; i < a.length; i++) { if (a[i] && !b[i]) ab++; if (!a[i] && b[i]) ba++; }
    const z = (ab - ba) / Math.sqrt(ab + ba || 1);
    return { onlyA: ab, onlyB: ba, z, pTwo: 2 * (1 - normCdf(Math.abs(z))) };
  };
  console.log(`\n## 配对比较 McNemar（模型 vs 固定最优基线）`);
  for (const [label, a, b] of [
    ["NQL杀 vs 固定杀大单", res.killRec["NQL"], res.killRec["固定杀大单"]],
    ["SG-3杀 vs 固定杀大单", res.killRec["SG-3(降级两票)"], res.killRec["固定杀大单"]],
    ["NQL双 vs 固定小单+大双", res.doubleRec["NQL"], res.doubleRec["固定小单+大双"]],
  ]) {
    const m = mcnemar(a, b);
    console.log(`${label}: 模型独对 ${m.onlyA} 期，基线独对 ${m.onlyB} 期，z=${m.z.toFixed(2)}，p=${fmtP(m.pTwo)}`);
  }
  console.log(`\n## 概率校准（越低越好）`);
  console.log(`Brier: NQL ${res.brierNql.toFixed(4)} vs 理论先验 ${res.brierTheory.toFixed(4)}`);
  console.log(`对数损失: NQL ${res.logNql.toFixed(4)} vs 理论先验 ${res.logTheory.toFixed(4)}`);
}

main();
