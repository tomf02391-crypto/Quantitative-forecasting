// 职责：QuantCore 赔率/EV/Kelly 纯计算内核与开奖解析。
// PC28 Quant Engine — 纯计算内核（999 条件归一，与 core/ev_table.py 同口径）
const VERSION = "1.0.0";
const YU28_KEY = process.env.YU28_API_KEY || "";
const YU28_BASE = "https://yu28.org/api";

// ---- 三骰枚举 ----
const TRIPLES = [];
for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) TRIPLES.push([a, b, c]);
const VALID = TRIPLES.filter(([a, b, c]) => !(a === 0 && b === 0 && c === 0)); // 999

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
const UNVERIFIED = new Set([]); // extreme 已按老板规则(0-5/22-27)核实
const ZERO_SUM = new Set(["sum_he", "dragon_tiger", "dragon_tiger_hu"]);
const LABELS = {
  big: "大", small: "小", odd: "单", even: "双", small_odd: "小单", big_even: "大双",
  big_odd: "大单", small_even: "小双", edge: "边", big_edge: "大边", small_edge: "小边",
  middle: "中", pair: "对子", straight: "顺子", triple: "豹子",
  sum_he: "合", dragon_tiger: "龙", dragon_tiger_hu: "虎",
};
const NUMBER_ODDS = {
  0: 918, 27: 918, 1: 308, 26: 308, 2: 158, 25: 158, 3: 98, 24: 98, 4: 65, 23: 65,
  5: 46, 22: 46, 6: 35, 21: 35, 7: 27, 20: 27, 8: 22, 19: 22, 9: 18, 18: 18,
  10: 15, 17: 15, 11: 14, 16: 14, 12: 13, 15: 13, 13: 13, 14: 13,
};
const GAMES = {
  pc28: {
    key: "pc28", title: "标准 PC28",
    odds: { big: 2.17, small: 2.17, odd: 2.17, even: 2.17, small_odd: 4.72, big_even: 4.72,
            big_odd: 4.32, small_even: 4.32, pair: 3.4, straight: 18, triple: 88,
            extreme: 15, sum_he: 9, dragon_tiger: 2, dragon_tiger_hu: 2,
            edge: 2.1, big_edge: 4.4, small_edge: 4.4, middle: 1.7 },
    scope: ["big_small", "combo"],
    trigger: (t) => t[0] + t[1] + t[2] === 13 || t[0] + t[1] + t[2] === 14,
    high: false,
  },
  pc28_high: {
    key: "pc28_high", title: "高倍 PC28",
    odds: { big: 2.84, small: 2.84, odd: 2.84, even: 2.84, small_odd: 6.79, big_even: 6.79,
            big_odd: 6.33, small_even: 6.33, pair: 3.1, straight: 15, triple: 70,
            extreme: 15, sum_he: 9, dragon_tiger: 2, dragon_tiger_hu: 2,
            edge: 2.1, big_edge: 4.4, small_edge: 4.4, middle: 1.7 },
    scope: ["big_small", "combo"],
    trigger: (t) => {
      const s = t[0] + t[1] + t[2];
      if (s === 13 || s === 14) return true;
      const sorted = [...t].sort((a, b) => a - b);
      if (sorted[0] === sorted[1] || sorted[1] === sorted[2]) return true;
      return sorted[0] + 1 === sorted[1] && sorted[1] + 1 === sorted[2];
    },
    high: true,
  },
  abc: {
    key: "abc", title: "abc 玩法",
    odds: { big: 1.98, small: 1.98, odd: 1.98, even: 1.98, small_odd: 4.8, big_even: 4.8, big_odd: 3.1, small_even: 3.1 },
    scope: ["big_small", "combo"], trigger: () => false, high: false,
  },
};
for (let n = 0; n < 28; n++) for (const g of Object.values(GAMES)) g.odds[`num_${n}`] = NUMBER_ODDS[n];

const GROUP = {
  big: "big_small", small: "big_small", odd: "big_small", even: "big_small",
  small_odd: "combo", big_even: "combo", big_odd: "combo", small_even: "combo",
  pair: "special", straight: "special", triple: "special",
  edge: "other", big_edge: "other", small_edge: "other", middle: "other",
  extreme: "other", sum_he: "other", dragon_tiger: "other", dragon_tiger_hu: "other",
};
function groupOf(m) { return m.startsWith("num_") ? "number" : (GROUP[m] || "other"); }

function hit(market, t) {
  if (market.startsWith("num_")) return t[0] + t[1] + t[2] === Number(market.slice(4));
  if (market === "pair") { const s = [...t].sort(); return s[0] === s[1] || s[1] === s[2]; }
  if (market === "triple") return t[0] === t[1] && t[1] === t[2];
  if (market === "straight") { const s = [...t].sort((a, b) => a - b).join(""); return ["123","234","345","456","678","789"].includes(s); }
  if (market === "extreme") { const sum = t[0] + t[1] + t[2]; return sum <= 5 || sum >= 22; }
  if (market === "dragon_tiger") return t[0] > t[2];
  if (market === "dragon_tiger_hu") return t[0] < t[2];
  return SETS[market] ? SETS[market].has(t[0] + t[1] + t[2]) : false;
}

// 结算：win -> odds-1；refund -> 0；lose -> -1
function settle(game, market, t) {
  const odds = game.odds[market];
  const win = hit(market, t);
  if (market === "dragon_tiger" || market === "dragon_tiger_hu") {
    if (t[0] === t[2]) return ["refund", 0];
    return win ? ["win", odds - 1] : ["lose", -1];
  }
  const applies = game.scope.includes(groupOf(market));
  if (applies && game.trigger(t)) return win ? ["refund", 0] : ["lose", -1];
  return win ? ["win", odds - 1] : ["lose", -1];
}

function evalMarket(game, market) {
  const universe = market === "num_0" ? TRIPLES : VALID; // num_0 在 999 全为输 → 退回 1000 口径
  const scale = market === "num_0" ? "full_1000" : "cond_999";
  let w = 0, l = 0, r = 0, ev = 0;
  for (const t of universe) {
    const [res, mult] = settle(game, market, t);
    if (res === "win") w++; else if (res === "refund") r++; else l++;
    ev += mult;
  }
  const n = universe.length;
  const pWin = w / n, pLose = l / n, pRef = r / n, evu = ev / n;
  const odds = game.odds[market];
  const denom = pWin + pLose;
  const pWinC = denom > 0 ? pWin / denom : 0;
  const pLoseC = denom > 0 ? pLose / denom : 0;
  const b = odds - 1;
  const kelly = (b > 0 && denom > 0) ? Math.max(0, (b * pWinC - pLoseC) / b) : 0;
  const fair = pWinC > 0 ? 1 + pLoseC / pWinC : Infinity;
  return { market, label: LABELS[market] || market, group: groupOf(market), odds, p_win: pWin, p_lose: pLose,
           p_refund: pRef, ev_per_unit: evu, roi_pct: evu * 100, fair_odds: fair, kelly_pct: kelly * 100,
           verified: !UNVERIFIED.has(market), scale };
}

// ---- 数据抓取/入库 ----
function parseDraw(raw) {
  const nbr = String(raw.nbr ?? raw.issue ?? raw.period ?? "").trim();
  if (!/^\d{5,12}$/.test(nbr)) throw new Error("bad_nbr");
  let nums = raw.nums;
  if (nums == null) {
    const body = String(raw.number ?? raw.opencode ?? "").split("=")[0];
    nums = body.match(/-?\d+/g) || [];
  }
  nums = nums.map(Number);
  if (nums.length !== 3 || nums.some((x) => !Number.isInteger(x) || x < 0 || x > 9)) throw new Error("bad_dice");
  let sum = raw.sum;
  if (sum == null) { const m = String(raw.number ?? "").match(/=\s*(\d+)/); sum = m ? Number(m[1]) : nums[0] + nums[1] + nums[2]; }
  sum = Number(sum);
  if (sum !== nums[0] + nums[1] + nums[2]) throw new Error("bad_sum");
  const combo = (sum >= 14 ? "大" : "小") + (sum % 2 ? "单" : "双");
  if (raw.combo && raw.combo !== combo) throw new Error("bad_combo");
  return { nbr, nums, sum, combo, time: String(raw.time ?? ""), source: String(raw.source ?? "jnd28.pw") };
}


// ---- 纯函数导出（零 I/O） ----
function history(db, limit) {
  const keys = Object.keys(db).sort((a, b) => Number(a) - Number(b));
  return keys.slice(-limit).map((k) => db[k]);
}
function rollingRoi(game, market, rows) {
  if (rows.length <= 1000) return { bets: 0, roi_pct: 0 };
  let net = 0, bets = 0;
  for (let i = 1000; i < rows.length; i++) {
    const [, mult] = settle(game, market, rows[i].nums);
    net += mult; bets++;
  }
  return { bets, roi_pct: bets ? (net / bets) * 100 : 0 };
}
function buildPlan(db, gameKey) {
  const game = GAMES[gameKey];
  const rows = history(db, 3000);
  const bankroll = 10000;
  const minEdge = 0.02;
  const rowsEval = [];
  for (const m of Object.keys(game.odds)) {
    if (m.startsWith("num_") || UNVERIFIED.has(m) || ZERO_SUM.has(m)) continue;
    const ev = evalMarket(game, m);
    const oos = rollingRoi(game, m, rows);
    const kellyUsed = ev.kelly_pct / 100 * 0.25;
    const stakeRaw = bankroll * kellyUsed;
    const hi = 3000;
    let stake = Math.min(stakeRaw, bankroll * 0.02, 300, hi);
    const qualified = ev.ev_per_unit >= minEdge && oos.bets >= 300 && oos.roi_pct > 0 && stake > 0;
    rowsEval.push({ ...ev, kelly_used_pct: kellyUsed * 100, stake: Math.round(stake * 100) / 100,
                    oos_roi_pct: Math.round(oos.roi_pct * 1000) / 1000, oos_bets: oos.bets, qualified });
  }
  rowsEval.sort((a, b) => b.ev_per_unit - a.ev_per_unit);
  const picks = rowsEval.filter((x) => x.qualified).slice(0, 3);
  const exposure = picks.reduce((s, x) => s + x.stake, 0);
  return { game: gameKey, game_title: game.title, bankroll, action: picks.length ? "下注" : "空仓",
           n_qualified: rowsEval.filter((x) => x.qualified).length,
           picks, exposure: Math.round(exposure * 100) / 100,
           exposure_pct: Math.round((exposure / bankroll) * 10000) / 100,
           top_table: rowsEval.slice(0, 12) };
}
function diagnose(db) {
  const keys = Object.keys(db).sort((a, b) => Number(a) - Number(b));
  const all = keys.map((k) => db[k]);
  const bySource = {};
  for (const d of all) bySource[d.source || "?"] = (bySource[d.source || "?"] || 0) + 1;
  let gaps = 0, missing = 0;
  for (let i = 1; i < keys.length; i++) {
    const a = Number(keys[i - 1]), b = Number(keys[i]);
    if (b - a > 1) { gaps++; missing += b - a - 1; }
  }
  const zero = all.filter((d) => d.sum === 0).length;
  return { count: keys.length, first: keys[0] || null, last: keys[keys.length - 1] || null,
           gaps, missing_periods: missing, zero_draws: zero,
           zero_pct: keys.length ? zero / keys.length : 0, by_source: bySource };
}
function chi2Of(db) {
  const rows = history(db, 3000);
  const counts = new Array(28).fill(0);
  for (const d of rows) if (d.sum >= 0 && d.sum <= 27) counts[d.sum]++;
  const n = rows.length;
  const exp = new Array(28).fill(0);
  for (const [a, b, c] of TRIPLES) exp[a + b + c]++;
  let chi2 = 0;
  for (let i = 0; i < 28; i++) { const e = n * exp[i] / 1000; if (e > 0) chi2 += (counts[i] - e) ** 2 / e; }
  return Math.round(chi2 * 100) / 100;
}
function overview(db) {
  const rows = history(db, 3000);
  return { period: rows.length ? rows[rows.length - 1].nbr : null,
           count: Object.keys(db).length, rows_used: rows.length, chi2: chi2Of(db),
           plans: { pc28: buildPlan(db, "pc28"), pc28_high: buildPlan(db, "pc28_high") } };
}
export { VERSION, GAMES, LABELS, GROUP, parseDraw, evalMarket, buildPlan, diagnose, overview, history, chi2Of };
