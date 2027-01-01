// 职责：28 个 predict 型算法与注册表投票的冒烟测试（node test/algorithms.test.js）。
import assert from "node:assert";
import { allAlgorithms, predictAll, COMBOS, BASELINES, SIGNAL_ALGORITHMS } from "../src/algorithms/registry.js";
import { ORBIT_ALGORITHMS } from "../src/algorithms/orbit.js";

// 确定性伪历史（LCG），200 期升序
function fakeHistory(n = 200) {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Array.from({ length: n }, (_, i) => {
    const nums = [0, 1, 2].map(() => Math.floor(rnd() * 10));
    const sum = nums.reduce((a, b) => a + b, 0);
    const combo = `${sum >= 14 ? "大" : "小"}${sum % 2 ? "单" : "双"}`;
    return { nbr: String(3525000 + i), nums, sum, combo };
  });
}

const history = fakeHistory();
assert.equal(ORBIT_ALGORITHMS.length, 25, "Orbit 应有 25 个算法");

const algos = allAlgorithms();
assert.equal(algos.length, 28, "注册表应有 28 个 predict 型算法");
assert.equal(new Set(algos.map(a => a.id)).size, 28, "算法 id 不得重复");

for (const a of algos) {
  const p = a.predict(history);
  assert.ok(COMBOS.includes(p.kill), `${a.id} kill 合法: ${p.kill}`);
  assert.equal(p.pair.length, 2, `${a.id} pair 应为两组`);
  assert.ok(p.pair.every(c => COMBOS.includes(c)), `${a.id} pair 合法: ${p.pair}`);
  assert.ok(!p.pair.includes(p.kill), `${a.id} pair 不应含 kill`);
  assert.equal(typeof p.confidence, "number", `${a.id} confidence 应为数值`);
  console.log(`${a.id.padEnd(20)} ${a.name} kill=${p.kill} pair=${p.pair.join("+")}`);
}

// 空历史/短历史不抛错
for (const a of algos) assert.ok(COMBOS.includes(a.predict([]).kill), `${a.id} 空历史回退`);

const r = predictAll(history);
assert.equal(r.count, 28);
assert.deepEqual(r.baselines, { kill: 0.769, pair: 0.538 });
assert.deepEqual(BASELINES, { kill: 0.769, pair: 0.538 });
assert.equal(r.signals.length, 3);
assert.deepEqual(r.signals.map(s => s.id), SIGNAL_ALGORITHMS.map(s => s.id));
assert.ok(r.algorithms.every(a => !a.error), "全部算法无错误");
assert.ok(r.algorithms.every(a => a.confidence === null || (a.confidence >= 0 && a.confidence <= 1)), "confidence 归一 0-1");
const killTotal = Object.values(r.killVotes).reduce((a, b) => a + b, 0);
const pairTotal = Object.values(r.pairVotes).reduce((a, b) => a + b, 0);
assert.equal(killTotal, 28, "killVotes 求和应为 28");
assert.equal(pairTotal, 56, "pairVotes 求和应为 56");
console.log("killVotes", r.killVotes, "pairVotes", r.pairVotes);
console.log("ALGORITHMS TESTS PASSED (28/28)");
