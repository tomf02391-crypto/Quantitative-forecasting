// notify.js — 星枢双轨算法（AstraDual）· 官方预测播报
// 播报以 pc28.help /api/preview.json 的 predictionNext 四项官方预测为准：
//   官方预测期号/内容一更新，就播报一次（每期开奖后官方给出下一期预测）。
// 每 2 分钟由 GitHub Actions 在 build.js 之后调用；chat_id 自动发现。
import fs from "node:fs";
import path from "node:path";
import { fetchForecast, ALGO_NAME, ALGO_EN, REPORT_TITLE } from "./forecast.js";

const TOKEN = process.env.TG_BOT_TOKEN || "";
const SITE = path.join(process.cwd(), "site");
const STATE = path.join(SITE, ".notify_state.json");
const HELP = "https://pc28.help/api";

if (!TOKEN) { console.log("TG_BOT_TOKEN 未配置，跳过推送"); process.exit(0); }

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`TG ${method}: ${j.description || j.error_code}`);
  return j.result;
}
async function help(p) {
  const r = await fetch(`${HELP}/${p}`);
  if (!r.ok) throw new Error(`pc28.help ${p} HTTP ${r.status}`);
  return r.json();
}
function load() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; } }
function save(s) { fs.writeFileSync(STATE, JSON.stringify(s)); }
function escHtml(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

async function resolveChat() {
  if (process.env.TG_CHAT_ID) return process.env.TG_CHAT_ID;
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates?limit=20`);
  const j = await r.json();
  if (!j.ok) throw new Error(`getUpdates: ${j.description}`);
  for (const u of (j.result || []).reverse()) {
    const m = u.message || u.channel_post || u.edited_message || u.my_chat_member;
    const ch = m && (m.chat || (u.my_chat_member && u.my_chat_member.chat));
    if (ch && ch.id && String(ch.type) !== "bot") return String(ch.id);
  }
  return null;
}

function planSummary() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(SITE, "api", "plan_pc28_high.json"), "utf8"));
    if (p.action !== "下注" || !p.picks.length) return "当前空仓 — 观望就是仓位";
    return p.picks.map(x => `• ${x.label} ×${x.odds.toFixed(2)} · 期望 +${(x.ev_per_unit*100).toFixed(2)}% · 样本外 +${x.oos_roi_pct.toFixed(2)}% · ${x.stake.toFixed(2)} 元`).join("\n") + `\n总敞口 ${p.exposure.toFixed(2)} 元（${p.exposure_pct.toFixed(2)}%）`;
  } catch { return "—"; }
}

async function main() {
  const st = load();
  const chat = st.chat_id || await resolveChat();
  if (!chat) { console.log("尚未发现对话 chat_id：请给 @XingshusfBot 发送 /start"); return; }
  if (st.chat_id !== chat) { st.chat_id = chat; save(st); }

  // 官方预测（播报主口径）
  const pv = await help("preview.json");
  const pn = pv.predictionNext || {};
  const order = ["单双", "大小", "双组", "杀组"];
  const predNbr = String((pn["单双"] && pn["单双"].nbr) || (pn["杀组"] && pn["杀组"].nbr) || "");
  const predKey = predNbr + "|" + order.map(k => (pn[k] && pn[k].predict) || "").join("|");
  if (!predNbr) { console.log("官方尚无下期预测，跳过"); return; }
  if (st.pred_key === predKey) { console.log("官方预测未更新 " + predNbr + "，跳过"); return; }

  const f = await fetchForecast(10);
  const wr = pv.winRate || {};
  const winLine = Object.keys(wr).length ? "近期命中率 " + Object.entries(wr).map(([k, v]) => k + " " + v + "%").join(" · ") : "";
  const predLines = [
    `单双 <b>${escHtml((pn["单双"] && pn["单双"].predict) || "—")}</b> · 大小 <b>${escHtml((pn["大小"] && pn["大小"].predict) || "—")}</b>`,
    `双组 <b>${escHtml((pn["双组"] && pn["双组"].predict) || "—")}</b> · 杀组 <b>${escHtml((pn["杀组"] && pn["杀组"].predict) || "—")}</b>`,
  ];

  const text =
    `🎯 <b>官方预测播报 · 第 ${predNbr} 期</b>\n` +
    `<i>${ALGO_NAME} ${ALGO_EN} · 数据源 pc28.help /api/preview</i>\n` +
    `\n📡 <b>官方下期预测</b>\n${predLines.join("\n")}` +
    (winLine ? `\n${escHtml(winLine)}` : "") +
    `\n\n📜 <b>${REPORT_TITLE}</b>（最近${f.lines.length}条）\n<pre>${escHtml(f.lines.join("\n"))}</pre>` +
    (f.nextLine ? `<b>${escHtml(f.nextLine)}</b>  ← 待开\n` : "") +
    `\n📊 双轨统计：🀄组 ${f.pairs} · 🀄杀 ${f.kills} · ❌ ${f.misses}\n` +
    `📌 <b>QuantCore 下注信号（高倍盘）</b>\n<pre>${escHtml(planSummary())}</pre>\n` +
    `🌐 <a href="https://pc28yc.cc.cd/">打开工作台</a>`;

  await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
  st.pred_key = predKey; st.pred_nbr = predNbr;
  st.last = String(pv.drawNbr || ""); st.at = new Date().toISOString();
  save(st);
  console.log("已播报官方预测 " + predNbr + " → chat " + chat);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
