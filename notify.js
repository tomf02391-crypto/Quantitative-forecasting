// notify.js — 星枢预测 Bot 静默播报
// 数据（官方 predictionNext）一更新就静默发一条，不回任何控制/状态消息。
// 算法选择：在 Telegram 私聊给 @XingshusfBot 发一次静默指令（Bot 不回复）：
//   /set official        只推官方四项预测
//   /set astradual       只推星枢双轨快报
//   /set quantcore       只推 QuantCore 下注信号
//   /set official,astradual,quantcore   全推（默认）
//   /off                 暂停推送
//   /on                  恢复推送
// 实时性：由 Altare 常驻 worker（worker.js）每 10 秒调用一次本脚本，
// 不再依赖 GitHub schedule（最短 5 分钟且经常延迟/丢弃，开奖周期只有 3.5 分钟，必然漏推）。
// 去重状态由 worker.js 存 Altare KV（无 KV 时用本地文件），重新部署不重推、不漏推当前期。
import fs from "node:fs";
import path from "node:path";
import { fetchForecast, ALGO_NAME, ALGO_EN, REPORT_TITLE } from "./forecast.js";
import { createLedger } from "./ledger.js";

const TOKEN = process.env.TG_BOT_TOKEN || "";
const SITE = path.join(process.cwd(), "site");
const STATE = path.join(SITE, ".notify_state.json");
const CONFIG = path.join(process.cwd(), "push_config.json");
const LEDGER_FILE = path.join(process.cwd(), "ledger.json");
const ledger = createLedger({
  load: async () => readJson(LEDGER_FILE, { version: 1, entries: [] }),
  save: async (data) => fs.writeFileSync(LEDGER_FILE, JSON.stringify(data)),
});
const HELP = "https://pc28.help/api";
const VALID = ["official", "astradual", "quantcore"];
const DEFAULT_CFG = { official: true, astradual: true, quantcore: true, enabled: true };

const IS_MAIN = process.argv[1] && process.argv[1].endsWith("notify.js");
if (!TOKEN && IS_MAIN) { console.log("TG_BOT_TOKEN 未配置，跳过推送"); process.exit(0); }

async function retryFetch(url, opt = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, { ...opt, signal: AbortSignal.timeout(8000) }); }
    catch (e) { if (i === tries - 1) throw e; await new Promise(r => setTimeout(r, 800 * (i + 1))); }
  }
}
async function tg(method, body) {
  const r = await retryFetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`TG ${method}: ${j.description || j.error_code}`);
  return j.result;
}
async function help(p) {
  const r = await retryFetch(`${HELP}/${p}`);
  if (!r.ok) throw new Error(`pc28.help ${p} HTTP ${r.status}`);
  return r.json();
}
function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } }
function escHtml(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// 指令鉴权：只认机主本人（TG_CHAT_ID）的私聊指令，其余一律忽略。
// 否则任何人私聊 Bot 发 /off 都能关停推送。
export function isOwnerCommand(update, ownerChatId) {
  const msg = update && update.message;
  if (!msg || !ownerChatId) return false;
  return String(msg.chat && msg.chat.id) === String(ownerChatId)
      && String(msg.from && msg.from.id) === String(ownerChatId);
}

// 静默读取并执行指令，不发送任何回复
async function applyCommands(st, ownerChatId) {
  const j = await retryFetch(`https://api.telegram.org/bot${TOKEN}/getUpdates?offset=${st.last_update || 0}&limit=30`);
  const d = await j.json();
  if (!d.ok || !d.result || !d.result.length) return st;
  let cfg = readJson(CONFIG, { ...DEFAULT_CFG });
  let last = st.last_update || 0;
  for (const u of d.result) {
    last = u.update_id + 1;
    if (!isOwnerCommand(u, ownerChatId)) continue;
    const txt = String((u.message || {}).text || "").trim();
    if (!txt.startsWith("/")) continue;
    const [cmd, arg] = txt.split(/\s+/);
    if (cmd === "/set" && arg) {
      const keys = arg.split(",").map(s => s.trim()).filter(s => VALID.includes(s));
      if (keys.length) {
        cfg = { official: false, astradual: false, quantcore: false, enabled: true };
        keys.forEach(k => cfg[k] = true);
        st.pred_key = ""; // 使下轮按新方案立即播报
      }
    } else if (cmd === "/off") cfg.enabled = false;
    else if (cmd === "/on") cfg.enabled = true;
  }
  st.last_update = last;
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 1));
  return st;
}

async function planSummary() {
  // 常驻循环的 checkout 会变旧：QuantCore 计划优先取线上最新版，失败才用本地副本
  let p = null;
  try {
    const r = await retryFetch("https://pc28yc.cc.cd/api/plan_pc28_high.json", {}, 1);
    if (r.ok) p = await r.json();
  } catch {}
  if (!p) p = readJson(path.join(SITE, "api", "plan_pc28_high.json"), {});
  if (p.action !== "下注" || !p.picks || !p.picks.length) return "当前空仓 — 观望就是仓位";
  return p.picks.map(x => `• ${x.label} ×${x.odds.toFixed(2)} · 期望 +${(x.ev_per_unit*100).toFixed(2)}% · 样本外 +${x.oos_roi_pct.toFixed(2)}% · ${x.stake.toFixed(2)} 元`).join("\n") + `\n总敞口 ${p.exposure.toFixed(2)} 元（${p.exposure_pct.toFixed(2)}%）`;
}

async function planPicks() {
  try {
    const r = await retryFetch("https://pc28yc.cc.cd/api/plan_pc28_high.json", {}, 1);
    if (r.ok) { const p = await r.json(); return p.action === "下注" ? (p.picks || []) : []; }
  } catch {}
  const p = readJson(path.join(SITE, "api", "plan_pc28_high.json"), {});
  return p.action === "下注" ? (p.picks || []) : [];
}

async function buildMessage(cfg, pv, f, predNbr) {
  const pn = pv.predictionNext || {}, wr = pv.winRate || {};
  const winLine = Object.keys(wr).length ? "近期命中率 " + Object.entries(wr).map(([k, v]) => k + " " + v + "%").join(" · ") : "";
  const predLines = [
    `单双 <b>${escHtml((pn["单双"] && pn["单双"].predict) || "—")}</b> · 大小 <b>${escHtml((pn["大小"] && pn["大小"].predict) || "—")}</b>`,
    `双组 <b>${escHtml((pn["双组"] && pn["双组"].predict) || "—")}</b> · 杀组 <b>${escHtml((pn["杀组"] && pn["杀组"].predict) || "—")}</b>`,
  ];
  const head = `🎯 <b>官方预测播报 · 第 ${predNbr} 期</b>\n<i>${ALGO_NAME} ${ALGO_EN}</i>\n`;
  const parts = [];
  if (cfg.official) parts.push(`📡 <b>官方下期预测</b>\n${predLines.join("\n")}${winLine ? "\n" + escHtml(winLine) : ""}`);
  if (cfg.astradual) {
    parts.push(`📜 <b>${REPORT_TITLE}</b>（最近${f.lines.length}条）\n<pre>${escHtml(f.lines.join("\n"))}</pre>` +
      (f.nextLine ? `<b>${escHtml(f.nextLine)}</b>  ← 待开` : "") +
      `\n📊 双轨统计：🀄组 ${f.pairs} · 🀄杀 ${f.kills} · ❌ ${f.misses}`);
  }
  if (cfg.quantcore) parts.push(`📌 <b>QuantCore 下注信号（高倍盘）</b>\n<pre>${escHtml(await planSummary())}</pre>`);
  if (!parts.length) return null;
  return head + "\n" + parts.join("\n\n") + `\n\n🌐 <a href="https://pc28yc.cc.cd/">打开工作台</a>`;
}

async function main() {
  let st = readJson(STATE, {});
  const chat = st.chat_id || process.env.TG_CHAT_ID;
  if (!chat) { console.log("无 chat_id"); return; }
  st = await applyCommands(st, chat);
  st.chat_id = chat;
  const cfg = readJson(CONFIG, { ...DEFAULT_CFG });
  if (cfg.enabled === false) { fs.writeFileSync(STATE, JSON.stringify(st)); console.log("推送已暂停"); return; }
  if (!cfg.official && !cfg.astradual && !cfg.quantcore) { fs.writeFileSync(STATE, JSON.stringify(st)); console.log("未选算法"); return; }

  const pv = await help("preview.json");
  // 账本结算上一期 + 每日 00:05 后发昨日日报（best-effort，失败不影响推送）
  try {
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
        await tg("sendMessage", { chat_id: chat, text:
          `🧾 <b>星枢日报 ${y}</b>\n播报 ${rep.periods} 期 · 已结算 ${rep.settledPeriods} 期\n` +
          `官方 单双 ${pct(rep.official?.单双)} 大小 ${pct(rep.official?.大小)} 双组 ${pct(rep.official?.双组)} 杀组 ${pct(rep.official?.杀组)}\n` +
          `QuantCore 模拟盈亏 ${rep.quantcore.pnl >= 0 ? "+" : ""}${rep.quantcore.pnl.toFixed(2)} 元 · 累计 ${rep.cumulativeEquity >= 0 ? "+" : ""}${rep.cumulativeEquity.toFixed(2)} 元 · 最大回撤 ${rep.maxDrawdown.toFixed(2)} 元`,
          parse_mode: "HTML" });
      }
      st.last_daily_report = todayCst;
    }
  } catch (e) { console.warn("ledger/daily:", e.message); }
  const pn = pv.predictionNext || {};
  const predNbr = String((pn["单双"] && pn["单双"].nbr) || (pn["杀组"] && pn["杀组"].nbr) || "");
  if (!predNbr) { fs.writeFileSync(STATE, JSON.stringify(st)); console.log("官方尚无下期预测"); return; }
  if (pv.drawNbr && Number(predNbr) <= Number(pv.drawNbr)) {
    fs.writeFileSync(STATE, JSON.stringify(st));
    console.log(`预测期 ${predNbr} 已开奖（最新 ${pv.drawNbr}），跳过过期推送`);
    return;
  }
  const predKey = predNbr + "|" + ["单双", "大小", "双组", "杀组"].map(k => (pn[k] && pn[k].predict) || "").join("|");
  if (st.pred_key === predKey) { fs.writeFileSync(STATE, JSON.stringify(st)); console.log("预测未更新 " + predNbr); return; }

  const f = await fetchForecast(10);
  const text = await buildMessage(cfg, pv, f, predNbr);
  if (text) {
    await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
    console.log("已静默播报 " + predNbr);
  }
  try {
    await ledger.recordBroadcast({
      nbr: predNbr, at: new Date().toISOString(),
      official: Object.fromEntries(["单双","大小","双组","杀组"].map(k => [k, (pn[k] && pn[k].predict) || null])),
      astradualNextLine: f.nextLine || null,
      quantcorePicks: cfg.quantcore ? await planPicks() : [],
      game: "high",
    });
  } catch (e) { console.warn("ledger record:", e.message); }
  st.pred_key = predKey; st.pred_nbr = predNbr; st.at = new Date().toISOString();
  fs.writeFileSync(STATE, JSON.stringify(st));
}
import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
