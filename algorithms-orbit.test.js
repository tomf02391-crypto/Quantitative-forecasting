import assert from "node:assert";
import { ORBIT_ALGORITHMS } from "./algorithms-orbit.js";

const COMBOS = ["小单", "小双", "大单", "大双"];
assert.equal(ORBIT_ALGORITHMS.length, 25, "应有 25 个算法");
assert.equal(new Set(ORBIT_ALGORITHMS.map((a) => a.id)).size, 25, "id 不重复");

// 100 期确定性伪历史（LCG，可复现）
let seed = 42;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const history = [];
for (let i = 0; i < 100; i++) {
  const nums = [0, 0, 0].map(() => Math.floor(rand() * 10));
  const sum = nums[0] + nums[1] + nums[2];
  history.push({
    nbr: String(3525000 + i), nums, sum,
    combo: (sum >= 14 ? "大" : "小") + (sum % 2 ? "单" : "双"),
  });
}

for (const algo of ORBIT_ALGORITHMS) {
  assert.ok(algo.name && algo.group && algo.tag && algo.desc, `${algo.id} 元数据完整`);
  const r = algo.predict(history);
  assert.ok(COMBOS.includes(r.kill), `${algo.id} kill 合法: ${r.kill}`);
  assert.ok(["大单", "小双"].includes(r.kill), `${algo.id} kill 经结构保护: ${r.kill}`);
  assert.equal(r.pair.length, 2, `${algo.id} pair 两项`);
  assert.ok(r.pair.every((c) => COMBOS.includes(c)), `${algo.id} pair 合法`);
  assert.ok(!r.pair.includes(r.kill), `${algo.id} pair 不含 kill`);
  assert.ok(Number.isFinite(r.confidence), `${algo.id} confidence 数值`);
  // 历史不足不抛错、回退结构先验
  const empty = algo.predict([]);
  assert.equal(empty.kill, "大单");
  assert.deepEqual(empty.pair, ["小单", "大双"]);
  const short = algo.predict(history.slice(0, 2));
  assert.ok(COMBOS.includes(short.kill));
  console.log(`${algo.id.padEnd(18)} ${algo.name} kill=${r.kill} pair=${r.pair.join("+")} conf=${r.confidence}`);
}
console.log("ORBIT ALGORITHMS TESTS PASSED (25/25)");
