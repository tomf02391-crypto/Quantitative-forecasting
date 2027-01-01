import assert from "node:assert/strict";
import { parseDraw, evalMarket, buildPlan, diagnose, overview, GAMES } from "./engine.js";

const d = parseDraw({ nbr: "3523351", number: "3+7+0=10", time: "2026-12-26 20:29:00", source: "yu28.org" });
assert.equal(d.sum, 10);
assert.equal(d.combo, "小双");
assert.deepEqual(d.nums, [3, 7, 0]);

const ev = evalMarket(GAMES.pc28_high, "big");
assert.ok(ev.ev_per_unit > -1 && ev.ev_per_unit < 1);
assert.ok(ev.fair_odds > 1);

const db = {};
for (let i = 0; i < 1200; i++) db[String(3520000 + i)] = parseDraw({ nbr: String(3520000 + i), nums: [i % 10, (i * 3) % 10, (i * 7) % 10], time: "", source: "test" });
const plan = buildPlan(db, "pc28_high");
assert.equal(plan.bankroll, 10000);
assert.ok(Array.isArray(plan.picks) && plan.picks.length <= 3);
assert.equal(diagnose(db).count, 1200);
assert.ok(overview(db).chi2 > 0);
console.log("ALL TESTS PASSED");

// ---- P0: Bot 指令鉴权 ----
const { isOwnerCommand } = await import("./notify.js");
const owner = "111";
assert.equal(isOwnerCommand({ message: { chat: { id: 111 }, from: { id: 111 }, text: "/off" } }, owner), true);
assert.equal(isOwnerCommand({ message: { chat: { id: 222 }, from: { id: 222 }, text: "/off" } }, owner), false);
assert.equal(isOwnerCommand({ message: { chat: { id: 111 }, from: { id: 222 }, text: "/off" } }, owner), false);
assert.equal(isOwnerCommand({ channel_post: { chat: { id: 111 }, text: "/off" } }, owner), false);
assert.equal(isOwnerCommand({ message: { chat: { id: 111 }, from: { id: 111 } } }, ""), false);

// ---- P0: 漏推自检 ----
const { PushMonitor } = await import("./alert.js");
let t = 0;
const mon = new PushMonitor({ staleMs: 8 * 60 * 1000, now: () => t });
assert.equal(mon.observe("已静默播报 100"), null);
t += 3.5 * 60 * 1000;
assert.equal(mon.observe("预测未更新 100"), null);
t += 3.5 * 60 * 1000;
assert.equal(mon.observe("已静默播报 101"), null);
t += 9 * 60 * 1000;
const stale = mon.observe("预测未更新 101");
assert.equal(stale.type, "stale");
assert.equal(mon.observe("预测未更新 101"), null); // 只告警一次
const rec = mon.observe("已静默播报 105");
assert.equal(rec.type, "recovered");
const mon2 = new PushMonitor({ staleMs: 1000, now: () => t });
mon2.observe("推送已暂停");
t += 60 * 60 * 1000;
assert.equal(mon2.check(), null); // 主动暂停不告警
console.log("P0 TESTS PASSED");

// ---- Orbit 合并：概率表与审计 ----
const { probabilityTable, auditDraws } = await import("./store.js");
const pt = probabilityTable();
assert.ok(Math.abs(pt.combos["大单"] - 0.231) < 1e-9);
assert.ok(Math.abs(pt.combos["小单"] - 0.269) < 1e-9);
const audit = auditDraws([
  { nbr: "1", nums: [1, 2, 3], sum: 6, combo: "小双" },
  { nbr: "3", nums: [9, 9, 9], sum: 27, combo: "大单" },
  { nbr: "4", nums: [0, 0, 1], sum: 5, combo: "小单" },
]);
assert.equal(audit.missingCount, 1);
assert.equal(audit.sumErrors, 1);
console.log("ORBIT MERGE TESTS PASSED");
