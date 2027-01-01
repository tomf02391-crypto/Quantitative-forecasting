// 职责：统一算法注册表——28 个 predict 型算法 + 信号类登记 + 全量预测投票。
// 所有算法统一接口：predict(history) -> {kill, pair:[a,b], confidence(0-1)}
// history: 开奖数组升序 [{nbr,nums,sum,combo}]，最后一项最新。
// 诚实基准：杀组固定杀大单期望 76.9%，双组小单+大双期望 53.8%（分布先验）。
import { newLearner, learn, predict as nqlPredict, newKillModel, killLearn, killPredict } from "./nova.js";
import { ORBIT_ALGORITHMS } from "./orbit.js";

export const COMBOS = ["小单", "小双", "大单", "大双"];
export const BASELINES = { kill: 0.769, pair: 0.538 };

const pairForKill = (kill) => COMBOS.filter(c => c !== kill)
  .sort((a, b) => ({ "小单": 0, "大双": 0, "小双": 1, "大单": 1 }[a] - { "小单": 0, "大双": 0, "小双": 1, "大单": 1 }[b]))
  .slice(0, 2);

// nova 的 past 期望倒序（past[0] 最近）且元素带 combination
const toPast = (history, n = 60) => history.slice(-n).reverse()
  .map(d => ({ ...d, combination: d.combo }));

function trainNql(history) {
  const L = newLearner();
  for (let i = 40; i < history.length; i++) {
    learn(L, toPast(history.slice(0, i)), history[i].combo);
  }
  return L;
}

export const CORE_ALGORITHMS = [
  {
    id: "structural_baseline", name: "结构先验基线", group: "core", tag: "数学",
    desc: "固定杀大单、双组小单+大双。分布先验期望杀组76.9%/双组53.8%，所有算法的对照基准。",
    predict: () => ({ kill: "大单", pair: ["小单", "大双"], confidence: 0.769 }),
  },
  {
    id: "nql", name: "NQL 在线学习", group: "core", tag: "学习",
    desc: "Nova Quantum Learner 在线学习择杀。走步回测4806期76.76%，未证实优于基线。",
    predict: (history) => {
      if (history.length < 50) return { kill: "大单", pair: ["小单", "大双"], confidence: 0.769 };
      const L = trainNql(history);
      const p = nqlPredict(L, toPast(history));
      const kill = COMBOS.includes(p?.kill) ? p.kill : "大单";
      return { kill, pair: p?.double?.length === 2 ? p.double : pairForKill(kill), confidence: p?.conf ? p.conf / 100 : 0.76 };
    },
  },
  {
    id: "sg3", name: "SG-3 三票杀组", group: "core", tag: "融合",
    desc: "NQL+杀组模型+官方票融合（无官方票时降级两票）。回测降级版75.74%，显著差于基线，影子观察中。",
    predict: (history) => {
      if (history.length < 50) return { kill: "大单", pair: ["小单", "大双"], confidence: 0.769 };
      const L = trainNql(history);
      const M = newKillModel();
      for (let i = 40; i < history.length; i++) killLearn(M, toPast(history.slice(0, i)), history[i].combo);
      const p = killPredict(L, M, toPast(history), null, null);
      const kill = COMBOS.includes(p?.kill ?? p) ? (p?.kill ?? p) : "大单";
      return { kill, pair: pairForKill(kill), confidence: 0.76 };
    },
  },
];

// 外部/信号类算法（不走 predict(history)，由各自管线产出，注册表统一登记）
export const SIGNAL_ALGORITHMS = [
  { id: "official", name: "官方四项预测", group: "signal", tag: "官方", desc: "pc28.help 官方单双/大小/双组/杀组，账本逐期验证中。" },
  { id: "astradual", name: "AstraDual 星枢双轨", group: "signal", tag: "双轨", desc: "官方杀组/双组双轨判定快报。" },
  { id: "quantcore", name: "QuantCore 赔率信号", group: "signal", tag: "EV", desc: "engine.js 赔率/EV/Kelly 计划，模拟账验证中，未与实际平台规则核对。" },
];

export function allAlgorithms() {
  return [...CORE_ALGORITHMS, ...ORBIT_ALGORITHMS];
}

// Orbit 原置信度为 0-100，统一归一到 0-1
const normConf = (c) => (typeof c === "number" && Number.isFinite(c) ? (c > 1 ? c / 100 : c) : null);

export function predictAll(history) {
  const algos = allAlgorithms();
  const results = algos.map(a => {
    try {
      const p = a.predict(history);
      return { id: a.id, name: a.name, group: a.group, tag: a.tag, kill: p.kill, pair: p.pair, confidence: normConf(p.confidence) };
    } catch (e) {
      return { id: a.id, name: a.name, group: a.group, tag: a.tag, error: e.message };
    }
  });
  const killVotes = {}, pairVotes = {};
  for (const r of results) {
    if (r.kill) killVotes[r.kill] = (killVotes[r.kill] || 0) + 1;
    for (const c of r.pair || []) pairVotes[c] = (pairVotes[c] || 0) + 1;
  }
  return { baselines: BASELINES, count: results.length, algorithms: results, killVotes, pairVotes, signals: SIGNAL_ALGORITHMS };
}
