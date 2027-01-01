// 服务层单测：指令鉴权 / 漏推监控 / 账本 / 仲裁
import assert from "node:assert";
import { isOwnerCommand } from "../src/services/telegram.js";
import { PushMonitor } from "../src/services/alert.js";
import { createLedger } from "../src/services/ledger.js";
import { arbitrate, continuityCheck } from "../src/data/collector.js";

const upd = (chat, from) => ({ message: { chat: { id: chat }, from: { id: from }, text: "/off" } });
assert.equal(isOwnerCommand(upd(1, 1), 1), true);
assert.equal(isOwnerCommand(upd(2, 2), 1), false);
assert.equal(isOwnerCommand(upd(1, 2), 1), false);
assert.equal(isOwnerCommand({ channel_post: {} }, 1), false);

let t = 0;
const mon = new PushMonitor({ staleMs: 1000, now: () => t });
mon.observe("已静默播报 100");
t = 2000;
assert.equal(mon.observe("").type, "stale");
assert.equal(mon.observe("已静默播报 101").type, "recovered");
mon.observe("推送已暂停");
t = 99999;
assert.equal(mon.check(), null);

let data = { version: 1, entries: [] };
const ledger = createLedger({ load: async () => data, save: async (d) => { data = d; } });
await ledger.recordBroadcast({ nbr: "100", at: "2027-01-02T00:00:00Z",
  official: { 单双: "单", 大小: "大", 双组: "大单+小双", 杀组: "大单" },
  astradualNextLine: null, quantcorePicks: [], game: "high" });
await ledger.settlePeriod("100", { nums: [1, 2, 3] });
const sum = await ledger.summary();
assert.equal(sum.periods, 1);
assert.equal(sum.settledPeriods, 1);

const d = (nbr, sum) => ({ nbr: String(nbr), nums: [0, 0, sum], sum, combo: "小单", time: "", source: "t" });
const arb = arbitrate([d(1, 5), d(2, 6)], [d(1, 5), d(2, 9)]);
assert.equal(arb.stats.confirmed, 1);
assert.equal(arb.stats.conflicts, 1);
assert.equal(continuityCheck([d(1, 5), d(3, 5)]).ok, false);

console.log("SERVICES TESTS PASSED");
