// notify.js — 每 2 分钟检测新一期开奖，向 Telegram 推送预测与信号
// 由 GitHub Actions 在 build.js 之后调用；无 Token 时静默跳过，不影响构建。
import fs from "node:fs";
import path from "node:path";

const TOKEN = process.env.TG_BOT_TOKEN || "";
const CHAT = process.env.TG_CHAT_ID || "";
const KEY = process.env.YU28_API_KEY || "";
const HELP = "https://pc28.help/api";
const SITE = path.join(process.cwd(), "site");
const STATE = path.join(SITE, ".notify_state.json");

if (!TOKEN || !CHAT) { console.log("TG_BOT_TOKEN / TG_CHAT_ID 未配置，跳过推送"); process.exit(0); }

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
async function yu28(p) {
  const r = await fetch(`https://yu28.org/api/${p}${p.includes("?") ? "&" : "?"}key=${KEY}`);
  if (!r.ok) throw new Error(`yu28 ${p} HTTP ${r.status}`);
  return r.json();
}
function load() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; } }
function save(s) { fs.writeFileSync(STATE, JSON.stringify(s)); }

function build() {
  const d = JSON.parse(fs.readFileSync(path.join(SITE, "api", "pc28help.json"), "utf8"));
  const pv = d.preview || {}, pn = pv.predictionNext || {}, wr = pv.winRate || {};
  const plan = JSON.parse(fs.readFileSync(path.join(SITE, "api", "plan_pc28_high.json"), "utf8"));
  const sha = (d.dt_kill && d.dt_kill.items) || [];
  const lines = [];
  lines.push("🎲 <b>PC28 量子决策台 · 实时推送</b>");
  lines.push("期号 <code>" + (pv.drawNbr || "—") + "</code> → 下期 " + (pv.drawNbr ? pv.drawNbr + 1 : "—") + " · 倒计时 " + (pv.countdown || "—"));
  lines.push("");
  lines.push("📡 <b>官方下期预测</b>");
  lines.push("单双 <b>" + (pn["单双"] ? pn["单双"].predict : "—") + "</b> · 大小 <b>" + (pn["大小"] ? pn["大小"].predict : "—") + "</b>");
  lines.push("双组 <b>" + (pn["双组"] ? pn["双组"].predict : "—") + "</b> · 杀组 <b>" + (pn["杀组"] ? pn["杀组"].predict : "—") + "</b>");
  if (Object.keys(wr).length) lines.push("近期命中率：" + Object.entries(wr).map(([k, v]) => k + " " + v + "%").join(" · "));
  lines.push("");
  lines.push("📌 <b>QuantCore 下注信号（高倍盘）</b>");
  if (plan.action === "下注" && plan.picks.length) {
    for (const x of plan.picks) lines.push("• " + x.label + " ×" + x.odds.toFixed(2) + " · 每元期望 +" + (x.ev_per_unit * 100).toFixed(2) + "% · 样本外 +" + x.oos_roi_pct.toFixed(2) + "% · <b>" + x.stake.toFixed(2) + " 元</b>");
    lines.push("总敞口 " + plan.exposure.toFixed(2) + " 元（" + plan.exposure_pct.toFixed(2) + "%）");
  } else lines.push("当前空仓 — 观望就是仓位");
  if (sha.length) {
    lines.push("");
    lines.push("🏅 <b>杀组大厅 Top3（近100期）</b>");
    sha.slice(0, 3).forEach((x, i) => lines.push((i + 1) + ". " + x.name + " " + x.hit100 + " · 连中 " + x.streak));
  }
  lines.push("");
  lines.push("🌐 <a href=\"https://pc28yc.cc.cd/\">打开工作台</a>");
  return lines.join("\n");
}

async function main() {
  const [kj, yj] = await Promise.all([help("kj.json?nbr=1"), KEY ? yu28("kj.json?nbr=1") : Promise.resolve(null)]);
  const nbr = String((kj.data && kj.data[0] && kj.data[0].nbr) || (yj && yj.data && yj.data[0] && yj.data[0].nbr) || "");
  const st = load();
  if (!nbr) { console.log("无开奖数据"); return; }
  if (st.last === nbr) { console.log("期号未变化 " + nbr + "，跳过"); return; }
  const text = build();
  await tg("sendMessage", { chat_id: CHAT, text, parse_mode: "HTML", disable_web_page_preview: true });
  save({ last: nbr, at: new Date().toISOString() });
  console.log("已推送 " + nbr);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
