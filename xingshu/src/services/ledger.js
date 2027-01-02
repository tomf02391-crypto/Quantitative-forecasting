// 职责：播报账本——记账、结算、命中率与模拟盈亏日报。
// ledger.js — Telegram 推送账本（纯逻辑 + 可注入存储）
//
// 存储：createLedger({ load, save })，load/save 为 async 函数，存取一个 JSON 对象
//   { version: 1, entries: [...] }
// 先可存 Altare KV（整个对象一个 key），以后迁 Postgres 时换 load/save 即可，
// 本模块不感知存储介质。内存维护 entries 数组，每次变更后 save 整体写回。
//
// QuantCore 结算口径（与 engine.js settle 等价，engine 未导出 settle 故在此复刻）：
//   - 命中：+stake * (odds - 1)；退本：0；未中：-stake
//   - 退本触发：market 属于 game.scope（big_small / combo）且 game.trigger(nums) 为真
//     且本注原本命中时退本；触发但未命中仍判输。
//     高倍盘 pc28_high 的 trigger = 和值 13/14，或对子，或顺子。
//     标准盘 pc28 的 trigger = 和值 13/14。abc 无退本。
//   - 龙虎（dragon_tiger/_hu）：首尾相等退本。
//   - odds 以 pick 自带的为准（播报时锁定的赔率），缺失时回退 GAMES 赔率表。
import { GAMES, LABELS } from "../algorithms/engine.js";

const COMBOS = ["大单", "大双", "小单", "小双"];
const LABEL_TO_MARKET = Object.fromEntries(
  Object.entries(LABELS).map(([market, label]) => [label, market])
);

// ---- engine.js hit/groupOf 的等价复刻（未导出） ----
const SETS = {
  big: new Set([...Array(14).keys()].map((x) => x + 14)),
  small: new Set([...Array(14).keys()]),
  odd: new Set([...Array(14).keys()].map((x) => x * 2 + 1)),
  even: new Set([...Array(14).keys()].map((x) => x * 2)),
  small_odd: new Set([1, 3, 5, 7, 9, 11, 13]),
  big_even: new Set([14, 16, 18, 20, 22, 24, 26]),
  big_odd: new Set([15, 17, 19, 21, 23, 25, 27]),
  small_even: new Set([0, 2, 4, 6, 8, 10, 12]),
  edge: new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]),
  big_edge: new Set([18, 19, 20, 21, 22, 23, 24, 25, 26, 27]),
  small_edge: new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]),
  middle: new Set([10, 11, 12, 13, 14, 15, 16, 17]),
  sum_he: new Set([9, 18, 27]),
};
const GROUP = {
  big: "big_small", small: "big_small", odd: "big_small", even: "big_small",
  small_odd: "combo", big_even: "combo", big_odd: "combo", small_even: "combo",
  pair: "special", straight: "special", triple: "special",
  edge: "other", big_edge: "other", small_edge: "other", middle: "other",
  extreme: "other", sum_he: "other", dragon_tiger: "other", dragon_tiger_hu: "other",
};
function groupOf(m) { return m.startsWith("num_") ? "number" : (GROUP[m] || "other"); }
function hitMarket(market, t) {
  const sum = t[0] + t[1] + t[2];
  if (market.startsWith("num_")) return sum === Number(market.slice(4));
  if (market === "pair") { const s = [...t].sort((a, b) => a - b); return s[0] === s[1] || s[1] === s[2]; }
  if (market === "triple") return t[0] === t[1] && t[1] === t[2];
  if (market === "straight") { const s = [...t].sort((a, b) => a - b).join(""); return ["123","234","345","456","678","789"].includes(s); }
  if (market === "extreme") { const sum = t[0] + t[1] + t[2]; return sum <= 5 || sum >= 22; }
  if (market === "dragon_tiger") return t[0] > t[2];
  if (market === "dragon_tiger_hu") return t[0] < t[2];
  return SETS[market] ? SETS[market].has(sum) : false;
}

// 单注结算：返回 { result: "win"|"refund"|"lose", mult, pnl }
export function settlePick(pick, nums, gameKey = "pc28_high") {
  const game = GAMES[gameKey] || GAMES.pc28_high;
  const market = pick.market || LABEL_TO_MARKET[pick.label] || "";
  const odds = Number(pick.odds ?? game.odds[market]);
  const stake = Number(pick.stake) || 0;
  const win = market ? hitMarket(market, nums) : false;
  let result;
  if (market === "dragon_tiger" || market === "dragon_tiger_hu") {
    result = nums[0] === nums[2] ? "refund" : win ? "win" : "lose";
  } else if (game.scope.includes(groupOf(market)) && game.trigger(nums)) {
    result = win ? "refund" : "lose"; // 触发退本规则：命中退本，未中照输
  } else {
    result = win ? "win" : "lose";
  }
  const mult = result === "win" ? odds - 1 : result === "refund" ? 0 : -1;
  return { result, mult, pnl: round2(stake * mult) };
}

// ---- 工具 ----
function round2(x) { return Math.round((Number(x) || 0) * 100) / 100; }
function toIso(at) {
  if (at == null) return new Date().toISOString();
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
const SHANGHAI_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
function shanghaiDate(iso) { return SHANGHAI_DATE.format(new Date(iso)); } // YYYY-MM-DD
function comboOf(sum) { return (sum >= 14 ? "大" : "小") + (sum % 2 ? "单" : "双"); }
function combosIn(text) {
  if (!text) return [];
  return String(text).match(/大单|大双|小单|小双/g) || [];
}

// 双轨 nextLine 形如 "20期 杀小双 大单小单"：杀后第一个组合是杀组目标，其余是双组
export function parseNextLine(nextLine) {
  const combos = combosIn(nextLine);
  if (!combos.length) return null;
  const kill = /杀/.test(String(nextLine)) ? combos[0] : null;
  const pair = kill ? combos.slice(1) : combos;
  return { kill, pair };
}

function normalizeOfficial(official) {
  if (!official) return null;
  const pick = (...keys) => {
    for (const k of keys) {
      const v = official[k];
      if (v == null) continue;
      return typeof v === "object" ? String(v.predict ?? "") : String(v);
    }
    return "";
  };
  const out = {
    单双: pick("单双", "oddEven", "oddeven"),
    大小: pick("大小", "bigSmall", "bigsmall"),
    双组: pick("双组", "pair", "doubleGroup"),
    杀组: pick("杀组", "kill", "killGroup"),
  };
  return Object.values(out).some(Boolean) ? out : null;
}

function normalizePick(p) {
  const market = p.market || LABEL_TO_MARKET[p.label] || "";
  return {
    market,
    label: p.label || LABELS[market] || market,
    odds: p.odds != null ? Number(p.odds) : null,
    stake: Number(p.stake) || 0,
    ev: p.ev ?? p.ev_per_unit ?? null,
  };
}

// 累计净值序列的最大回撤（起点 0 计入峰值）
function maxDrawdown(pnls) {
  let equity = 0, peak = 0, dd = 0;
  for (const pnl of pnls) {
    equity += pnl;
    if (equity > peak) peak = equity;
    if (peak - equity > dd) dd = peak - equity;
  }
  return round2(dd);
}

export function createLedger({ load, save } = {}) {
  if (typeof load !== "function" || typeof save !== "function") {
    throw new TypeError("createLedger 需要 { load, save } 两个 async 函数");
  }
  let entries = null; // null = 尚未 load

  async function ensureLoaded() {
    if (entries !== null) return;
    const data = await load();
    entries = Array.isArray(data) ? data : Array.isArray(data?.entries) ? data.entries : [];
  }
  async function persist() {
    await save({ version: 1, entries });
  }
  const byNbr = (nbr) => entries.find((e) => String(e.nbr) === String(nbr));

  // 记录一期播报。同一期号重复播报只记一次（仅更新播报时刻/延迟）。
  async function recordBroadcast(entry) {
    await ensureLoaded();
    const nbr = String(entry.nbr ?? entry.period ?? "");
    if (!nbr) throw new TypeError("recordBroadcast 需要 nbr（期号）");
    const at = toIso(entry.at ?? entry.broadcastAt);
    const existing = byNbr(nbr);
    if (existing) {
      existing.at = at;
      if (entry.delaySec != null) existing.delaySec = Number(entry.delaySec);
      await persist();
      return { recorded: false, duplicate: true, entry: existing };
    }
    const record = {
      nbr,
      at,
      date: shanghaiDate(at),
      official: normalizeOfficial(entry.official),
      astradualNextLine: entry.astradualNextLine ?? entry.nextLine ?? null,
      quantcorePicks: (entry.quantcorePicks ?? entry.picks ?? []).map(normalizePick),
      game: entry.game || "pc28_high",
      delaySec: entry.delaySec != null ? Number(entry.delaySec) : null,
      settled: false,
      result: null,
    };
    entries.push(record);
    entries.sort((a, b) => Number(a.nbr) - Number(b.nbr));
    await persist();
    return { recorded: true, duplicate: false, entry: record };
  }

  // 开奖结算。draw: { nums: [a,b,c] } 或 [a,b,c]（也接受 { num } 仅和值，
  // 但退本判定需要三骰，缺 nums 时 QuantCore 按无触发结算并标注 numsMissing）。
  async function settlePeriod(nbr, draw) {
    await ensureLoaded();
    const entry = byNbr(nbr);
    if (!entry) return { settled: false, reason: "not_found", nbr: String(nbr) };
    if (entry.settled) return { settled: false, duplicate: true, entry };

    const nums = Array.isArray(draw) ? draw : draw?.nums;
    const sum = nums ? nums[0] + nums[1] + nums[2] : Number(draw?.num ?? draw?.sum);
    if (!Number.isFinite(sum)) throw new TypeError("settlePeriod 需要 draw.nums 或 draw.num");
    const combo = comboOf(sum);

    const officialHits = entry.official ? {
      单双: entry.official.单双 ? entry.official.单双 === (sum % 2 ? "单" : "双") : null,
      大小: entry.official.大小 ? entry.official.大小 === (sum >= 14 ? "大" : "小") : null,
      双组: entry.official.双组 ? combosIn(entry.official.双组).includes(combo) : null,
      杀组: entry.official.杀组 ? !combosIn(entry.official.杀组).includes(combo) : null,
    } : null;

    let astradual = null;
    const parsed = parseNextLine(entry.astradualNextLine);
    if (parsed) {
      const szHit = parsed.pair.includes(combo);
      const shaHit = parsed.kill ? combo !== parsed.kill : null;
      astradual = {
        kill: parsed.kill, pair: parsed.pair, shaHit, szHit,
        outcome: szHit ? "pair" : shaHit ? "kill" : "miss", // 🀄组 / 🀄杀 / ❌
      };
    }

    const picks = entry.quantcorePicks.map((p) => {
      const s = settlePick(p, nums || [0, 0, sum], entry.game);
      return { ...p, result: s.result, pnl: s.pnl };
    });
    const pnl = round2(picks.reduce((acc, p) => acc + p.pnl, 0));

    entry.settled = true;
    entry.result = {
      nums: nums || null,
      numsMissing: !nums,
      sum, combo,
      officialHits,
      astradual,
      quantcore: {
        picks,
        staked: round2(picks.reduce((acc, p) => acc + p.stake, 0)),
        pnl,
      },
      pnl,
      settledAt: new Date().toISOString(),
    };
    await persist();
    return { settled: true, duplicate: false, entry };
  }

  function aggregate(list) {
    const settled = list.filter((e) => e.settled);
    const official = {};
    for (const key of ["单双", "大小", "双组", "杀组"]) {
      const judged = settled.filter((e) => e.result.officialHits?.[key] != null);
      const hits = judged.filter((e) => e.result.officialHits[key]).length;
      official[key] = { hits, total: judged.length, rate: judged.length ? hits / judged.length : null };
    }
    const dual = settled.filter((e) => e.result.astradual);
    const astradual = {
      pair: dual.filter((e) => e.result.astradual.outcome === "pair").length,
      kill: dual.filter((e) => e.result.astradual.outcome === "kill").length,
      miss: dual.filter((e) => e.result.astradual.outcome === "miss").length,
      total: dual.length,
    };
    astradual.pairRate = dual.length ? astradual.pair / dual.length : null;
    astradual.killOrPairRate = dual.length ? (astradual.pair + astradual.kill) / dual.length : null;

    const allPicks = settled.flatMap((e) => e.result.quantcore.picks);
    const quantcore = {
      picks: allPicks.length,
      wins: allPicks.filter((p) => p.result === "win").length,
      refunds: allPicks.filter((p) => p.result === "refund").length,
      losses: allPicks.filter((p) => p.result === "lose").length,
      staked: round2(allPicks.reduce((acc, p) => acc + p.stake, 0)),
      pnl: round2(settled.reduce((acc, e) => acc + e.result.pnl, 0)),
    };
    return { official, astradual, quantcore };
  }

  // 日报：dateStr 为 Asia/Shanghai 日期 YYYY-MM-DD，按播报时刻归日
  async function dailyReport(dateStr) {
    await ensureLoaded();
    const day = entries.filter((e) => e.date === dateStr);
    const agg = aggregate(day);
    const upToDay = entries
      .filter((e) => e.settled && e.date <= dateStr)
      .sort((a, b) => Number(a.nbr) - Number(b.nbr));
    const dayPnls = day.filter((e) => e.settled)
      .sort((a, b) => Number(a.nbr) - Number(b.nbr)).map((e) => e.result.pnl);
    return {
      date: dateStr,
      periods: day.length,
      settledPeriods: day.filter((e) => e.settled).length,
      ...agg,
      pnl: agg.quantcore.pnl, // 当日模拟净盈亏
      cumulativeEquity: round2(upToDay.reduce((acc, e) => acc + e.result.pnl, 0)),
      maxDrawdown: maxDrawdown(upToDay.map((e) => e.result.pnl)), // 截至当日累计口径
      dayMaxDrawdown: maxDrawdown(dayPnls),
    };
  }

  async function summary() {
    await ensureLoaded();
    const agg = aggregate(entries);
    const settledSorted = entries.filter((e) => e.settled)
      .sort((a, b) => Number(a.nbr) - Number(b.nbr));
    return {
      periods: entries.length,
      settledPeriods: settledSorted.length,
      pendingPeriods: entries.length - settledSorted.length,
      ...agg,
      pnl: agg.quantcore.pnl,
      cumulativeEquity: agg.quantcore.pnl,
      maxDrawdown: maxDrawdown(settledSorted.map((e) => e.result.pnl)),
      firstNbr: entries[0]?.nbr ?? null,
      lastNbr: entries[entries.length - 1]?.nbr ?? null,
    };
  }

  async function list() { await ensureLoaded(); return entries; }

  return { recordBroadcast, settlePeriod, dailyReport, summary, list };
}
