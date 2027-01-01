// collector.test.js — mock fetch 单测：node collector.test.js
import assert from "node:assert/strict";
import {
  fetchDrawsHelp, fetchDrawsYu28, arbitrate, continuityCheck, backfillPlan,
} from "./collector.js";

const jsonRes = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

// ---- 解析：pc28.help（含坏行跳过计数、超时信号、nbr 上限钳制）----
let seenUrl, seenOpt;
const helpFetch = async (url, opt) => {
  seenUrl = url; seenOpt = opt;
  return jsonRes({ data: [
    { nbr: "3525620", date: "2027-01-01", time: "12:00:00", number: "9+4+0", num: "13", combination: "小单" },
    { nbr: "3525621", date: "2027-01-01", time: "12:03:30", number: "8+8+8", num: "24", combination: "大双" },
    { nbr: "3525622", number: "坏数据", num: "x", combination: "?" },          // 解析失败
    { nbr: "3525623", number: "1+2+3", num: "99", combination: "小单" },      // 和值不一致
  ]});
};
const help = await fetchDrawsHelp(500, helpFetch);
assert.match(seenUrl, /pc28\.help\/api\/kj\.json\?nbr=100$/); // 钳到 100
assert.ok(seenOpt.signal instanceof AbortSignal);
assert.equal(help.length, 2);
assert.equal(help.skipped, 2);
assert.equal(help.total, 4);
assert.deepEqual(help[0], {
  nbr: "3525620", nums: [9, 4, 0], sum: 13, combo: "小单",
  time: "2027-01-01 12:00:00", source: "pc28.help",
});

// ---- 解析：yu28（key 拼接、"a+b+c=sum" 格式）----
const yuFetch = async (url) => {
  seenUrl = url;
  return jsonRes({ data: [
    { nbr: 3525620, time: "2027-01-01 12:00:00", number: "9+4+0=13" },
    { nbr: 3525621, time: "2027-01-01 12:03:30", number: "8+8+7=23" }, // 与 help 冲突
    { nbr: 3525622, time: "2027-01-01 12:07:00", number: "0+0+1=1" },  // 只有 yu28 有
  ]});
};
const yu = await fetchDrawsYu28(3, "KEY123", yuFetch);
assert.match(seenUrl, /yu28\.org\/api\/kj\.json\?nbr=3&key=KEY123$/);
assert.equal(yu.length, 3);
assert.equal(yu.skipped, 0);
assert.equal(yu[0].source, "yu28.org");
await assert.rejects(() => fetchDrawsYu28(3, "", yuFetch), /key missing/);
await assert.rejects(
  () => fetchDrawsHelp(1, async () => jsonRes({}, false, 503)), /HTTP 503/);

// ---- 仲裁三种情况 ----
const arb = arbitrate(help, yu);
assert.equal(arb.confirmed.length, 1);
assert.equal(arb.confirmed[0].nbr, "3525620");
assert.equal(arb.confirmed[0].status, "confirmed");
assert.deepEqual(arb.confirmed[0].sources, ["pc28.help", "yu28.org"]);
assert.equal(arb.conflicts.length, 1);
assert.equal(arb.conflicts[0].nbr, "3525621");
assert.deepEqual(arb.conflicts[0].help.nums, [8, 8, 8]);
assert.deepEqual(arb.conflicts[0].yu28.nums, [8, 8, 7]);
assert.ok(!arb.confirmed.some((d) => d.nbr === "3525621")); // 冲突不进 confirmed
assert.equal(arb.single.length, 1);
assert.equal(arb.single[0].nbr, "3525622");
assert.equal(arb.single[0].status, "single");
assert.deepEqual(arb.stats, {
  helpCount: 2, yu28Count: 3, confirmed: 1, single: 1,
  conflicts: 1, total: 3, duplicates: 0,
});

// ---- 连续性 ----
const cont = continuityCheck([
  { nbr: "100" }, { nbr: "101" }, { nbr: "104" }, { nbr: "105" }, { nbr: "108" }, { nbr: "108" },
]);
assert.equal(cont.ok, false);
assert.deepEqual(cont.missing, ["102", "103", "106", "107"]);
assert.deepEqual(cont.gaps, [
  { from: "102", to: "103", count: 2 },
  { from: "106", to: "107", count: 2 },
]);
assert.deepEqual(cont.duplicates, ["108"]);
assert.equal(continuityCheck(["1", "2", "3"]).ok, true);
assert.deepEqual(continuityCheck([]), {
  ok: true, count: 0, min: null, max: null, missing: [], gaps: [], duplicates: [],
});

// ---- 回填计划 ----
const plan = backfillPlan(["100", "101", "104"], "107", 2);
assert.equal(plan.total, 5);
assert.deepEqual(plan.batches, [["102", "103"], ["105", "106"], ["107"]]);
assert.equal(plan.batchSize, 2);
// maxBatch 超过 100 钳到 100；无缺失时 batches 为空
const plan2 = backfillPlan(["100", "101"], "101", 500);
assert.equal(plan2.batchSize, 100);
assert.equal(plan2.total, 0);
assert.deepEqual(plan2.batches, []);
// existing 为空：只计划最新一期；fromNbr 指定全量回填
assert.deepEqual(backfillPlan([], "200").batches, [["200"]]);
const plan3 = backfillPlan([], "205", 100, { fromNbr: "200" });
assert.equal(plan3.total, 6);
assert.deepEqual(plan3.batches, [["200", "201", "202", "203", "204", "205"]]);

console.log("COLLECTOR TESTS PASSED");
