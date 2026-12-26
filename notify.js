// notify.js — 星枢双轨算法（AstraDual）实时推送
// 每 2 分钟由 GitHub Actions 在 build.js 之后调用；期号变化才推，避免刷屏。
// chat_id 自动发现：优先 TG_CHAT_ID，否则从 getUpdates 里认第一个与 bot 对话的 chat。
import fs from "node:fs";
import path from "node:path";
import { fetchForecast, forecastText, ALGO_NAME, ALGO_EN, REPORT_TITLE } from "./forecast.js";

const TOKEN = process.env.TG_BOT_TOKEN || "";
const KEY = process.env.YU28_API_KEY || "";
const SITE = path.join(process.cwd(), "site");
const STATE = path.join(SITE, ".notify_state.json");

if (!TOKEN) { console.log("TG_BOT_TOKEN 未配置，跳过推送"); process.exit(0); }

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`TG ${method}: ${j.description || j.error_code}`);
  return j.result;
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
  if (!chat) {
    console.log("尚未发现对话 chat_id：请给 @XingshusfBot 发送 /start，下轮自动认到并开推");
    return;
  }
  if (st.chat_id !== chat) { st.chat_id = chat; save(st); }

  // 期号去重：用官方 kj 最新期号
  const r = await fetch("https://pc28.help/api/kj.json?nbr=1");
  const kj = await r.json();
  const nbr = String((kj.data && kj.data[0] && kj.data[0].nbr) || "");
  if (!nbr) { console.log("无开奖数据"); return; }
  if (st.last === nbr) { console.log("期号未变化 " + nbr + "，跳过"); return; }

  const f = await fetchForecast(10);
  const text =
    `<b>${REPORT_TITLE}</b> · <i>${ALGO_NAME} ${ALGO_EN}</i>\n` +
    `最近${f.lines.length}条记录：\n` +
    `<pre>${escHtml(f.lines.join("\n"))}</pre>\n` +
    `<b>${escHtml(f.nextLine)}</b>  ← 待开\n` +
    `\n📊 双轨统计：🀄组 ${f.pairs} · 🀄杀 ${f.kills} · ❌ ${f.misses}\n` +
    `📌 <b>QuantCore 下注信号（高倍盘）</b>\n<pre>${escHtml(planSummary())}</pre>\n` +
    `🌐 <a href="https://pc28yc.cc.cd/">打开工作台</a>`;

  await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
  st.last = nbr; st.at = new Date().toISOString(); save(st);
  console.log("已推送 " + nbr + " → chat " + chat);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
