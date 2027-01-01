// 职责：算法审核模块单测——统计工具、走步回测小样本、QuantCore 枚举对账（node test/audit.test.js）。
import assert from "node:assert";
import { runAudit, wilsonCI, mcnemar, binomialExactP, auditQuantCore } from "../src/algorithms/audit.js";

// 统计工具
const [lo, hi] = wilsonCI(769, 1000);
assert.ok(lo < 0.769 && hi > 0.769 && lo > 0.73 && hi < 0.80, `Wilson CI 合理: ${lo}-${hi}`);
assert.equal(binomialExactP(0, 0), 1);
assert.ok(binomialExactP(10, 0) < 0.01, "10:0 应显著");
assert.ok(binomialExactP(50, 50) > 0.9, "50:50 不显著");
const mc = mcnemar(30, 10);
assert.equal(mc.discordant, 40);
assert.ok(mc.pExact < 0.01);

// 确定性伪历史（LCG）700 期
function fakeHistory(n = 700) {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Array.from({ length: n }, (_, i) => {
    const nums = [0, 1, 2].map(() => Math.floor(rnd() * 10));
    const sum = nums.reduce((a, b) => a + b, 0);
    return { nbr: String(3525000 + i), nums, sum, combo: `${sum >= 14 ? "大" : "小"}${sum % 2 ? "单" : "双"}` };
  });
}

const r = runAudit(fakeHistory(), { window: 200, evalLast: 120, recentN: 60 });
assert.equal(r.algorithms.length, 28, "审核覆盖全部 28 个算法");
assert.equal(r.data.evaluated, 120);
assert.equal(r.data.recentEvaluated, 60);
for (const a of r.algorithms) {
  assert.equal(a.n, 120, `${a.id} 评估期数`);
  assert.equal(a.errors, 0, `${a.id} 无异常`);
  assert.ok(a.killRate >= 0 && a.killRate <= 1);
  assert.ok(a.killCI95[0] <= a.killRate && a.killRate <= a.killCI95[1] + 1e-9);
  assert.ok(a.mcnemarKill.pExact >= 0 && a.mcnemarKill.pExact <= 1);
  assert.ok(a.mcnemarKill.pBonferroni >= a.mcnemarKill.pExact - 1e-12);
  assert.equal(a.lookahead.truncationInvariant, true, `${a.id} 截断不变（无未来函数）`);
  assert.equal(a.lookahead.deterministic, true, `${a.id} 确定性`);
  assert.equal(a.lookahead.noInputMutation, true, `${a.id} 不修改入参`);
  console.log(`${a.id.padEnd(20)} kill=${(a.killRate * 100).toFixed(1)}% pair=${(a.pairRate * 100).toFixed(1)}% guard=${(a.guardRate * 100).toFixed(0)}%`);
}
// 基线自身：与自己配对不一致对为 0，p=1
const base = r.algorithms.find((a) => a.id === "structural_baseline");
assert.equal(base.mcnemarKill.discordant, 0);
assert.equal(base.mcnemarKill.pExact, 1);
assert.equal(base.degenerate, true, "基线恒杀大单属设计退化");
// Orbit 算法结构保护应 100% 生效
for (const a of r.algorithms.filter((x) => x.source.startsWith("Orbit"))) {
  assert.equal(a.guardRate, 1, `${a.id} kill 只落大单/小双`);
}

// QuantCore 独立枚举对账
const qc = auditQuantCore(fakeHistory());
assert.ok(Math.abs(qc.comboProbability1000["大单"] - 0.231) < 1e-9);
assert.ok(Math.abs(qc.comboProbability1000["小单"] - 0.269) < 1e-9);
assert.ok(Math.abs(qc.comboProbability999["小双"] - 230 / 999) < 1e-9);
for (const [key, g] of Object.entries(qc.games)) {
  // extreme 缺陷已修复（2027-01-02 审核后），全部市场 EV 与独立枚举一致
  assert.deepEqual(g.mismatchMarkets.map((m) => m.market), [], `${key} EV 与独立枚举一致`);
  console.log(`quantcore ${key}: ${g.markets.length} markets, top EV ${g.markets[0].market} ${(g.markets[0].evPerUnit * 100).toFixed(2)}%`);
}
assert.ok(qc.plan && qc.plan.rules, "buildPlan 复核输出存在");

console.log("AUDIT TESTS PASSED");
