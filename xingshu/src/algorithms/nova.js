// 职责：NQL 在线学习引擎与 SG-3 三票杀组。
// nova.js — 星枢自研算法引擎（Nova Quantum v2.0）
// 内核：NQL 在线学习引擎（Nova Quantum Learner）——
//   五维特征 [遗漏归一, 近5计数, 近10计数, 1阶马尔可夫转移率, 交替信号]
//   每组合一组权重，逻辑回归 softmax 多分类，逐期梯度在线更新
// 输出：四组合概率分布 → 杀组=概率最低，双组=概率前二
// 走步回测（4806期，docs/backtest-report.md）：杀组 76.76%，vs 理论最优基准76.9%（固定杀大单）无显著优势

export const NOVA_NAME = "Nova Quantum Learner";
export const NOVA_CN = "星枢在线学习引擎";
export const ALGO_VERSION = "NQL v2.0";

const GROUPS = ["小单", "小双", "大单", "大双"];
const dot = (w, f) => w.reduce((s, x, i) => s + x * f[i], 0);
const sig = z => 1 / (1 + Math.exp(-z));

// ---- 特征工程 ----
function feats(past, g) {
  const o = (() => { let c = 0; for (const x of past) { if (x.combination === g) break; c++ } return c })();
  const c5 = past.slice(0, 5).filter(x => x.combination === g).length;
  const c10 = past.slice(0, 10).filter(x => x.combination === g).length;
  const last = past[0] ? past[0].combination : null;
  const t1 = {}; let t1n = 0;
  for (let i = 1; i < past.length; i++) {
    if (past[i].combination === last) { t1[past[i - 1].combination] = (t1[past[i - 1].combination] || 0) + 1; t1n++ }
  }
  const trans = last && t1[last] ? (t1[g] || 0) / t1n : 0.25;
  const alt = (past.length > 1 && past[1].combination === g) ? 1 : 0;
  return [o / 10, c5 / 5, c10 / 10, trans, alt];
}
const softmax = v => { const e = v.map(x => Math.exp(x)); const s = e.reduce((a, b) => a + b, 0); return e.map(x => x / s) };

export function newLearner() {
  const W = {};
  for (const g of GROUPS) W[g] = [0, 0, 0, 0, 0];
  return { W, lr: 0.02, trained: 0 };
}
export function learn(L, past, actual) {
  const F = {}, P = {};
  for (const g of GROUPS) { F[g] = feats(past, g); P[g] = dot(L.W[g], F[g]) }
  const prob = softmax(Object.values(P));
  GROUPS.forEach((g, gi) => {
    const y = g === actual ? 1 : 0;
    for (let k = 0; k < 5; k++) L.W[g][k] += L.lr * (y - prob[gi]) * F[g][k];
  });
  L.trained++;
}
export function predict(L, past) {
  const F = {}, P = {};
  for (const g of GROUPS) { F[g] = feats(past, g); P[g] = dot(L.W[g], F[g]) }
  const prob = softmax(Object.values(P));
  const ranked = [...GROUPS].sort((a, b) => P[b] - P[a]);
  const probs = {};
  GROUPS.forEach((g, gi) => probs[g] = Math.round(prob[gi] * 1000) / 10);
  return {
    algo: NOVA_NAME, cn: NOVA_CN, version: ALGO_VERSION,
    kill: ranked[3], double: ranked.slice(0, 2),
    probs,
    conf: Math.round((100 - probs[ranked[3]] * 4) * 10) / 10,
    rationale: `NQL 五维特征 → 概率 [${GROUPS.map(g => g + ':' + probs[g] + '%').join(' ')}]`,
  };
}

// 项目数据接入：全量历史训练 + 实时预测
export function novaReport(historyRows, recentRows) {
  const L = newLearner();
  const chron = [...historyRows].reverse();
  for (let i = 40; i < chron.length - 1; i++) {
    learn(L, chron.slice(Math.max(0, i - 60), i).reverse(), chron[i].combination);
  }
  const past = (recentRows && recentRows.length ? recentRows : chron.slice(-60)).slice(0, 60).reverse();
  const live = predict(L, past);
  return { nova: live, at: new Date().toISOString(), trained: L.trained };
}

// 生成文本快报
export function novaText(rep, nextNbr) {
  const short = String(nextNbr || "").slice(-2);
  const n = rep.nova;
  const lines = [];
  lines.push(`◆ ${n.cn} ${n.algo} ${n.version}`);
  lines.push(`   杀${n.kill}  双${n.double.join("+")}  置信${n.conf}%`);
  lines.push(`   ${n.rationale}`);
  return lines.join("\n");
}

// ============================================================
// 杀组专用引擎（SG-3 融合）：NQL概率 + 专用杀组模型 + 官方杀组
// 历史声称回测400期79.3%不可复现；降级两票走步4806期为75.74%，显著差于固定杀大单（见 docs/backtest-report.md）
// ============================================================
export const SG_NAME = "星枢三票杀组";
export const SG_EN = "SG-3 Fusion";

function killFeats7(past, g) {
  const o = (() => { let c = 0; for (const x of past) { if (x.combination === g) break; c++ } return c })();
  const c5 = past.slice(0, 5).filter(x => x.combination === g).length;
  const c10 = past.slice(0, 10).filter(x => x.combination === g).length;
  let streak = 0; for (const x of past) { if (x.combination === g) streak++; else break }
  const gaps = []; let lst = -1;
  for (let i = 0; i < past.length && gaps.length < 6; i++) { if (past[i].combination === g) { if (lst >= 0) gaps.push(i - lst); lst = i } }
  const avgGap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 4;
  const gapRatio = avgGap > 0 ? o / avgGap : 1;
  const lastC = past[0] ? past[0].combination : null;
  const t1 = {}; let t1n = 0;
  for (let i = 1; i < past.length; i++) { if (past[i].combination === lastC) { t1[past[i - 1].combination] = (t1[past[i - 1].combination] || 0) + 1; t1n++ } }
  const trans = lastC && t1[lastC] ? (t1[g] || 0) / t1n : 0.25;
  return [o / 10, c5 / 5, c10 / 10, streak / 3, gapRatio / 3, trans, 1];
}

export function newKillModel() {
  const W = {}; for (const g of GROUPS) W[g] = [0, 0, 0, 0, 0, 0, 0];
  return { W, lr: 0.08, trained: 0 };
}
export function killLearn(M, past, actual) {
  for (const g of GROUPS) {
    const f = killFeats7(past, g);
    const y = g === actual ? 1 : 0;
    const p = sig(dot(M.W[g], f));
    for (let k = 0; k < 7; k++) M.W[g][k] += M.lr * (y - p) * f[k] * (y === 0 ? 0.6 : 1);
  }
  M.trained++;
}

// officialKill: 官方当前杀组；officialRate: 官方近30期命中率（动态权重）
export function killPredict(L, M, past, officialKill, officialRate) {
  const P = {}; for (const g of GROUPS) P[g] = dot(L.W[g], feats(past, g));
  const prob = softmax(Object.values(P));
  const probArr = {}; GROUPS.forEach((g, gi) => probArr[g] = prob[gi]);
  const pA = {}; for (const g of GROUPS) pA[g] = sig(dot(M.W[g], killFeats7(past, g)));
  const norm = v => { const mn = Math.min(...Object.values(v)), mx = Math.max(...Object.values(v)); const o = {}; for (const g of GROUPS) o[g] = (v[g] - mn) / ((mx - mn) || 1); return o };
  const n1 = norm(probArr), n2 = norm(pA);
  const wOff = officialRate > 0.85 ? 0.5 : officialRate > 0.78 ? 0.4 : officialRate > 0.72 ? 0.25 : 0;
  const S = {};
  for (const g of GROUPS) S[g] = (1 - n1[g]) * 0.6 + (1 - n2[g]) * 0.8 + (g === officialKill ? wOff : 0);
  const ranked = [...GROUPS].sort((a, b) => S[b] - S[a]);
  const kill = ranked[0];
  const byProb = [...GROUPS].sort((a, b) => probArr[b] - probArr[a]);
  const double = byProb.slice(0, 2);
  const margin = S[ranked[0]] - S[ranked[1]];
  return {
    algo: SG_NAME, cn: "星枢三票杀组", version: "SG-3",
    kill, double,
    conf: Math.round(Math.min(95, 60 + margin * 40) * 10) / 10,
    official: { kill: officialKill, rate: Math.round(officialRate * 1000) / 10, weight: wOff },
    probs: Object.fromEntries(GROUPS.map(g => [g, Math.round(probArr[g] * 1000) / 10])),
    rationale: "三票融合: NQL概率 + 专用杀组模型 + 官方(权重" + wOff + ")",
  };
}

export function sgReport(historyRows, recentRows, officialKill, officialRate) {
  const L = newLearner();
  const M = newKillModel();
  const chron = [...historyRows].reverse();
  for (let i = 40; i < chron.length - 1; i++) {
    const past = chron.slice(Math.max(0, i - 60), i).reverse();
    learn(L, past, chron[i].combination);
    killLearn(M, past, chron[i].combination);
  }
  const past = (recentRows && recentRows.length ? recentRows : chron.slice(-60)).slice(0, 60).reverse();
  const nqlLive = predict(L, past);
  const sg = killPredict(L, M, past, officialKill, officialRate || 0.75);
  return { nql: nqlLive, sg, at: new Date().toISOString(), trained: L.trained };
}
