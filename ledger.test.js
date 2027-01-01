// ledger.test.js — node ledger.test.js 直接跑
import assert from "node:assert";
import { createLedger, settlePick, parseNextLine } from "./ledger.js";

function memoryStore(initial = null) {
  let data = initial;
  return {
    load: async () => (data ? JSON.parse(JSON.stringify(data)) : null),
    save: async (obj) => { data = JSON.parse(JSON.stringify(obj)); },
    dump: () => data,
  };
}

const store = memoryStore();
const ledger = createLedger(store);

// ---- 记录 ----
const r1 = await ledger.recordBroadcast({
  nbr: "3525700",
  at: "2027-01-01T12:00:00+08:00",
  official: { 单双: "单", 大小: "大", 双组: "大单,小双", 杀组: "小单" },
  astradualNextLine: "00期 杀小单 大单小双",
  quantcorePicks: [
    { market: "big_odd", label: "大单", odds: 6.33, stake: 100, ev: 0.0315 },
    { label: "小双", odds: 6.33, stake: 50, ev: 0.0305 }, // 无 market，靠 label 反查
  ],
  delaySec: 9,
});
assert.equal(r1.recorded, true);
assert.equal(r1.entry.date, "2027-01-01");
assert.equal(r1.entry.quantcorePicks[1].market, "small_even");
assert.equal(store.dump().entries.length, 1); // 已 save 写回

// ---- 去重：同号只记一次，仅更新时刻 ----
const dup = await ledger.recordBroadcast({
  nbr: 3525700, at: "2027-01-01T12:01:00+08:00",
  official: { 单双: "双" }, delaySec: 12,
});
assert.equal(dup.recorded, false);
assert.equal(dup.duplicate, true);
assert.equal((await ledger.list()).length, 1);
assert.equal(dup.entry.at, "2027-01-01T04:01:00.000Z"); // 时刻已更新
assert.equal(dup.entry.official.单双, "单"); // 预测不被覆盖
assert.equal(dup.entry.delaySec, 12);

// ---- 结算：命中（大单，和值15，非触发）----
const s1 = await ledger.settlePeriod("3525700", { nums: [4, 5, 6] }); // 15 大单；顺子→高倍盘触发！
assert.equal(s1.settled, true);
assert.equal(s1.entry.result.sum, 15);
assert.equal(s1.entry.result.combo, "大单");
// 顺子触发退本：大单命中→退本0；小双未中→照输 -50
assert.equal(s1.entry.result.quantcore.picks[0].result, "refund");
assert.equal(s1.entry.result.quantcore.picks[0].pnl, 0);
assert.equal(s1.entry.result.quantcore.picks[1].result, "lose");
assert.equal(s1.entry.result.pnl, -50);
assert.deepEqual(s1.entry.result.officialHits, { 单双: true, 大小: true, 双组: true, 杀组: true });
assert.equal(s1.entry.result.astradual.outcome, "pair"); // 🀄组

// 重复结算幂等
const s1b = await ledger.settlePeriod("3525700", { nums: [1, 1, 1] });
assert.equal(s1b.duplicate, true);
assert.equal(s1b.entry.result.sum, 15);
// 不存在期号
assert.equal((await ledger.settlePeriod("9999999", { nums: [1, 2, 3] })).reason, "not_found");

// ---- settlePick 口径直测 ----
assert.deepEqual(settlePick({ market: "big_odd", odds: 6.33, stake: 100 }, [7, 5, 3]), // 15大单 无触发
  { result: "win", mult: 6.33 - 1, pnl: 533 });
assert.equal(settlePick({ market: "big", odds: 2.84, stake: 100 }, [5, 4, 5]).result, "refund"); // 14 对子+13/14 触发，大命中退本
assert.equal(settlePick({ market: "small", odds: 2.84, stake: 100 }, [5, 4, 5]).result, "lose"); // 触发但未中照输
assert.equal(settlePick({ market: "big", odds: 2.17, stake: 100 }, [6, 4, 4], "pc28").result, "refund"); // 标准盘 14 触发
assert.equal(settlePick({ market: "big", odds: 2.17, stake: 100 }, [5, 5, 5], "pc28").result, "win"); // 标准盘豹子不触发
assert.equal(settlePick({ market: "big", odds: 2.84, stake: 100 }, [5, 5, 5]).result, "refund"); // 高倍盘对子触发
assert.equal(settlePick({ market: "dragon_tiger", odds: 2, stake: 10 }, [5, 0, 5]).result, "refund");
assert.equal(settlePick({ market: "pair", odds: 3.1, stake: 10 }, [5, 5, 1]).result, "win"); // special 不在 scope，不退本
assert.deepEqual(parseNextLine("20期 杀小双 大单小单"), { kill: "小双", pair: ["大单", "小单"] });

// ---- 日报 + 回撤 ----
// 构造盈亏序列（同日）：-50（上）→ +533 → -300 → -300
async function addPeriod(nbr, at, pick, nums) {
  await ledger.recordBroadcast({
    nbr, at,
    official: { 单双: "双", 大小: "小", 双组: "小双,大单", 杀组: "大双" },
    astradualNextLine: "杀大双 小双大单",
    quantcorePicks: [pick],
  });
  await ledger.settlePeriod(nbr, { nums });
}
await addPeriod("3525701", "2027-01-01T12:10:00+08:00",
  { market: "big_odd", label: "大单", odds: 6.33, stake: 100 }, [7, 5, 3]); // +533 大单
await addPeriod("3525702", "2027-01-01T12:20:00+08:00",
  { market: "big_odd", label: "大单", odds: 6.33, stake: 300 }, [2, 4, 6]); // -300 小双
await addPeriod("3525703", "2027-01-01T12:30:00+08:00",
  { market: "big_odd", label: "大单", odds: 6.33, stake: 300 }, [1, 3, 4]); // -300 小双(8)
// 次日一期（上海时间跨日：UTC 16:30 = 上海次日 00:30）
await addPeriod("3525704", "2027-01-01T16:30:00Z",
  { market: "small_even", label: "小双", odds: 6.33, stake: 100 }, [2, 4, 6]); // +533

const day1 = await ledger.dailyReport("2027-01-01");
assert.equal(day1.periods, 4);
assert.equal(day1.settledPeriods, 4);
assert.equal(day1.pnl, -50 + 533 - 300 - 300);
assert.equal(day1.cumulativeEquity, -117);
assert.equal(day1.maxDrawdown, 600); // 峰值 483 → 谷底 -117
assert.equal(day1.dayMaxDrawdown, 600);
assert.equal(day1.official.单双.total, 4);
assert.equal(day1.official.单双.hits, 3); // 预测单/15单✓ 预测双/15单✗ 12双✓ 8双✓
assert.equal(day1.official.单双.rate, 0.75);
assert.equal(day1.astradual.total, 4);
assert.equal(day1.astradual.pair, 4); // 四期实际组合都在双组内
assert.equal(day1.astradual.kill, 0);
assert.equal(day1.astradual.miss, 0);
assert.equal(day1.quantcore.wins, 1);
assert.equal(day1.quantcore.refunds, 1);
assert.equal(day1.quantcore.losses, 3);

const day2 = await ledger.dailyReport("2027-01-02");
assert.equal(day2.periods, 1);
assert.equal(day2.pnl, 533);
assert.equal(day2.cumulativeEquity, 416);
assert.equal(day2.maxDrawdown, 600); // 累计口径不回落

const sum = await ledger.summary();
assert.equal(sum.periods, 5);
assert.equal(sum.settledPeriods, 5);
assert.equal(sum.pendingPeriods, 0);
assert.equal(sum.cumulativeEquity, 416);
assert.equal(sum.maxDrawdown, 600);

// ---- 从已有存储恢复（模拟 KV 重启）----
const ledger2 = createLedger(memoryStore(store.dump()));
assert.equal((await ledger2.summary()).periods, 5);
const dup2 = await ledger2.recordBroadcast({ nbr: "3525704", at: "2027-01-02T01:00:00+08:00" });
assert.equal(dup2.duplicate, true);

// ---- 双轨 kill / miss 结局 ----
const L3 = createLedger(memoryStore());
await L3.recordBroadcast({ nbr: "1", at: "2027-01-01T12:00:00+08:00", astradualNextLine: "杀大双 小双大单" });
assert.equal((await L3.settlePeriod("1", { nums: [1, 2, 4] })).entry.result.astradual.outcome, "kill"); // 小单：双组未中、杀组中
await L3.recordBroadcast({ nbr: "2", at: "2027-01-01T12:10:00+08:00", astradualNextLine: "杀大双 小双大单" });
assert.equal((await L3.settlePeriod("2", { nums: [6, 5, 5] })).entry.result.astradual.outcome, "miss"); // 大双：双轨皆失

console.log("LEDGER TESTS PASSED");
