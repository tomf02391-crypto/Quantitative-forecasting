// 播报服务：官方预测变化检测 → 组装消息 → Telegram 推送 → 账本记账/结算/日报
// 指令（机主私聊静默执行）：/set official,astradual,quantcore  /off  /on
import fs from "node:fs";
import { config, paths, DEFAULT_PUSH_CONFIG, PUSH_KEYS } from "../core/config.js";
import { retryFetch, readJson, writeJson, escHtml } from "../core/http.js";
import { sendText, isOwnerCommand, fetchUpdates } from "./telegram.js";
import { createLedger } from "./ledger.js";
import { currentPlan } from "./plan.js";
import { fetchForecast, ALGO_NAME, ALGO_EN, REPORT_TITLE } from "../algorithms/forecast.js";
import { predictAll, allAlgorithms } from "../algorithms/registry.js";
import { getDraws } from "../data/store.js";

const ledger = createLedger({
  load: async () => readJson(paths.ledger, { version: 1, entries: [] }),
  save: async (data) => fs.writeFileSync(paths.ledger, JSON.stringify(data)),
});
export { ledger };

async function help(p) {
  const r = await retryFetch(`${config.helpApi}/${p}`);
  if (!r.ok) throw new Error(`pc28.help ${p} HTTP ${r.status}`);
  return r.json();
}

async function applyCommands(st) {
  const updates = await fetchUpdates(st.last_update || 0);
  if (!updates.length) return st;
  let cfg = readJson(paths.pushConfig, { ...DEFAULT_PUSH_CONFIG });
  for (const u of updates) {
    st.last_update = u.update_id + 1;
    if (!isOwnerCommand(u, config.telegram.chatId)) continue;
    const txt = String((u.message || {}).text || "").trim();
    if (!txt.startsWith("/")) continue;
    const [rawCmd, arg] = txt.split(/\s+/); const cmd = rawCmd.split("@")[0]; console.log("[cmd]", cmd, arg || "");
    if (cmd === "/set" && arg) {
      const keys = arg.split(",").map(s => s.trim()).filter(s => PUSH_KEYS.includes(s));
      if (keys.length) {
        cfg = { official: false, astradual: false, quantcore: false, enabled: true };
        keys.forEach(k => cfg[k] = true);
        st.pred_key = "";
      }
    } else if (cmd === "/algo") {
      const algos = allAlgorithms();
      if (!arg || arg === "list") {
        await sendText("🧮 <b>推送算法切换</b>\n当前：" + escHtml(cfg.algoId || "vote") + "\n/algo vote = 28算法投票共识\n/algo off = 关闭算法段\n" + algos.map(a => "/algo " + a.id + " = " + a.name).join("\n"), true);
      } else {
        const hit = arg === "vote" || arg === "off" ? arg : algos.find(a => a.id === arg || a.name === arg)?.id;
        if (hit) { cfg.algoId = hit; st.pred_key = ""; await sendText("✅ 推送算法已切换：" + escHtml(hit === "vote" ? "28算法投票共识" : hit === "off" ? "关闭" : algos.find(a=>a.id===hit).name), true); }
        else await sendText("没这个算法，发 /algo 看列表", true);
      }
    } else if (cmd === "/off") cfg.enabled = false;
    else if (cmd === "/on") cfg.enabled = true;
  }
  writeJson(paths.pushConfig, cfg);
  writeJson(paths.state, st);
  return st;
}

const fetchPlan = currentPlan;
function planSummary(p) {
  if (p.action !== "下注" || !p.picks || !p.picks.length) return "当前空仓 — 观望就是仓位";
  return p.picks.map(x => `• ${x.label} ×${x.odds.toFixed(2)} · 期望 +${(x.ev_per_unit * 100).toFixed(2)}% · 样本外 +${x.oos_roi_pct.toFixed(2)}% · ${x.stake.toFixed(2)} 元`).join("\n")
    + `\n总敞口 ${p.exposure.toFixed(2)} 元（${p.exposure_pct.toFixed(2)}%）`;
}

async function algoSection(cfg) {
  const id = cfg.algoId || "vote";
  if (id === "off") return null;
  try {
    const draws = await getDraws(600);
    if (draws.length < 50) return null;
    const all = predictAll(draws);
    // 近50期真实命中
    const recent = (algo) => {
      let hits = 0, streak = 0;
      for (let i = draws.length - 50; i < draws.length; i++) {
        const p = algo.predict(draws.slice(Math.max(0, i - 500), i));
        const hit = p.kill !== draws[i].combo;
        if (hit) { hits++; streak = streak > 0 ? streak + 1 : 1; } else streak = streak < 0 ? streak - 1 : -1;
      }
      return { hits, streak };
    };
    if (id === "vote") {
      const kv = Object.entries(all.killVotes).sort((a,b)=>b[1]-a[1]);
      return `🧮 <b>28算法投票</b>\n杀组共识 <b>${kv[0][0]}</b>（${kv[0][1]}/28票）· ${kv.map(([k,v])=>k+v).join(" ")}`;
    }
    const algo = allAlgorithms().find(a => a.id === id);
    if (!algo) return null;
    const p = algo.predict(draws);
    const r = recent(algo);
    return `🧮 <b>${escHtml(algo.name)}</b>\n杀 <b>${p.kill}</b> · 双组 <b>${p.pair.join("+")}</b>\n近50期真实命中 ${r.hits}/50 · ${r.streak>0?"连中"+r.streak:"连错"+(-r.streak)}`;
  } catch (e) { console.warn("[broadcast] algo:", e.message); return null; }
}
function buildMessage(cfg, pv, f, predNbr, plan, algoText) {
  const pn = pv.predictionNext || {}, wr = pv.winRate || {};
  const winLine = Object.keys(wr).length ? "近期命中率 " + Object.entries(wr).map(([k, v]) => k + " " + v + "%").join(" · ") : "";
  const parts = [];
  if (cfg.official) parts.push(`📡 <b>官方下期预测</b>\n单双 <b>${escHtml(pn["单双"]?.predict || "—")}</b> · 大小 <b>${escHtml(pn["大小"]?.predict || "—")}</b>\n双组 <b>${escHtml(pn["双组"]?.predict || "—")}</b> · 杀组 <b>${escHtml(pn["杀组"]?.predict || "—")}</b>${winLine ? "\n" + escHtml(winLine) : ""}`);
  if (cfg.astradual) parts.push(`📜 <b>${REPORT_TITLE}</b>（最近${f.lines.length}条）\n<pre>${escHtml(f.lines.join("\n"))}</pre>` +
    (f.nextLine ? `<b>${escHtml(f.nextLine)}</b>  ← 待开` : "") +
    `\n📊 双轨统计：🀄组 ${f.pairs} · 🀄杀 ${f.kills} · ❌ ${f.misses}`);
  if (cfg.quantcore) parts.push(`📌 <b>QuantCore 下注信号（高倍盘）</b>\n<pre>${escHtml(planSummary(plan))}</pre>`);
  if (algoText) parts.push(algoText);
  if (!parts.length) return null;
  return `🎯 <b>官方预测播报 · 第 ${predNbr} 期</b>\n<i>${ALGO_NAME} ${ALGO_EN}</i>\n\n`
    + parts.join("\n\n") + `\n\n🌐 <a href="${config.siteUrl}">打开星枢</a>`;
}

async function settleAndDaily(st) {
  const kj = await help("kj.json?nbr=5");
  for (const d of (kj.data || [])) {
    const nums = String(d.number || "").split("+").map(Number);
    if (nums.length === 3 && nums.every(n => Number.isInteger(n)))
      await ledger.settlePeriod(String(d.nbr), { nums });
  }
  const nowCst = new Date(Date.now() + 8 * 3600e3);
  const todayCst = nowCst.toISOString().slice(0, 10);
  if (nowCst.getUTCHours() === 0 && nowCst.getUTCMinutes() >= 5 && st.last_daily_report !== todayCst) {
    const y = new Date(nowCst - 86400e3).toISOString().slice(0, 10);
    const rep = await ledger.dailyReport(y);
    if (rep.periods > 0) {
      const pct = (x) => x && x.rate != null ? (x.rate * 100).toFixed(1) + "%(" + x.hits + "/" + x.total + ")" : "—";
      await sendText(
        `🧾 <b>星枢日报 ${y}</b>\n播报 ${rep.periods} 期 · 已结算 ${rep.settledPeriods} 期\n` +
        `官方 单双 ${pct(rep.official?.单双)} 大小 ${pct(rep.official?.大小)} 双组 ${pct(rep.official?.双组)} 杀组 ${pct(rep.official?.杀组)}\n` +
        `QuantCore 模拟盈亏 ${rep.quantcore.pnl >= 0 ? "+" : ""}${rep.quantcore.pnl.toFixed(2)} 元 · 累计 ${rep.cumulativeEquity >= 0 ? "+" : ""}${rep.cumulativeEquity.toFixed(2)} 元 · 最大回撤 ${rep.maxDrawdown.toFixed(2)} 元`, true);
    }
    st.last_daily_report = todayCst;
  }
}

// 单次检查；返回 {status, period?} 供监控层观察
export async function broadcastOnce() {
  if (!config.telegram.token || !config.telegram.chatId) return { status: "no-token" };
  let st = readJson(paths.state, {});
  st = await applyCommands(st);
  st.chat_id = config.telegram.chatId;
  const cfg = readJson(paths.pushConfig, { ...DEFAULT_PUSH_CONFIG });
  const done = (status, period) => { writeJson(paths.state, st); return { status, period }; };
  if (cfg.enabled === false) return done("paused");
  if (!cfg.official && !cfg.astradual && !cfg.quantcore) return done("no-algo");

  const pv = await help("preview.json");
  try { await settleAndDaily(st); } catch (e) { console.warn("[broadcast] ledger/daily:", e.message); }
  const pn = pv.predictionNext || {};
  const predNbr = String(pn["单双"]?.nbr || pn["杀组"]?.nbr || "");
  if (!predNbr) return done("no-prediction");
  if (pv.drawNbr && Number(predNbr) <= Number(pv.drawNbr)) return done("expired", predNbr);
  const predKey = predNbr + "|" + ["单双", "大小", "双组", "杀组"].map(k => pn[k]?.predict || "").join("|");
  if (st.pred_key === predKey) return done("unchanged", predNbr);

  const [f, plan] = await Promise.all([fetchForecast(10), fetchPlan()]);
  const text = buildMessage(cfg, pv, f, predNbr, plan, await algoSection(cfg));
  if (text) { await sendText(text, true); console.log("[broadcast] 已播报 " + predNbr); }
  try {
    await ledger.recordBroadcast({
      nbr: predNbr, at: new Date().toISOString(),
      official: Object.fromEntries(["单双", "大小", "双组", "杀组"].map(k => [k, pn[k]?.predict || null])),
      astradualNextLine: f.nextLine || null,
      quantcorePicks: cfg.quantcore && plan.action === "下注" ? (plan.picks || []) : [],
      game: "high",
    });
  } catch (e) { console.warn("[broadcast] ledger record:", e.message); }
  st.pred_key = predKey; st.pred_nbr = predNbr; st.at = new Date().toISOString();
  return done("broadcast", predNbr);
}
