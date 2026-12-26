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
