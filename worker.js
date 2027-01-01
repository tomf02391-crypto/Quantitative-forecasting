// worker.js — Telegram 实时推送常驻进程（部署在 Altare App Hosting）
// 每 POLL_SECONDS 秒跑一次 notify.js 单次检查：官方 predictionNext 一变就立刻推送。
// 不要改回 GitHub schedule 触发：cron 最短 5 分钟且经常延迟/丢弃，开奖周期只有 3.5 分钟。
// 去重状态/推送配置：有 Altare KV（KV_URL/KV_NAMESPACE/KV_TOKEN）时存 KV，
// 重新部署不重推、不丢 /set 配置；没有 KV 时退回本地文件（重新部署可能重推当前期一次）。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { PushMonitor } from "./alert.js";
import { fetchDrawsHelp, fetchDrawsYu28, arbitrate, continuityCheck } from "./collector.js";
import { upsertDraws, syncLedger, dbStats, getDraws, auditDraws, probabilityTable } from "./store.js";

const POLL_MS = Number(process.env.POLL_SECONDS || 10) * 1000;
const STATE_FILE = path.join(process.cwd(), "site", ".notify_state.json");
const CONFIG_FILE = path.join(process.cwd(), "push_config.json");
const LEDGER_FILE = path.join(process.cwd(), "ledger.json");
const KV = process.env.KV_URL && process.env.KV_NAMESPACE && process.env.KV_TOKEN
  ? { url: process.env.KV_URL.replace(/\/$/, ""), ns: process.env.KV_NAMESPACE, token: process.env.KV_TOKEN }
  : null;

let lastNotifyAt = null, lastResult = "starting", running = false;
const monitor = new PushMonitor();

async function sendAlert(text) {
  const token = process.env.TG_BOT_TOKEN, chat = process.env.TG_CHAT_ID;
  if (!token || !chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) { console.warn("[worker] alert send failed:", e.message); }
}

async function handleMonitorEvent(ev) {
  if (!ev) return;
  if (ev.type === "stale") {
    console.warn(`[worker] STALE: no new period for ${ev.staleMinutes}m (last=${ev.period})`);
    await sendAlert(`⚠️ 星枢推送自检：已 ${ev.staleMinutes} 分钟没有新期号播报（最后一期 ${ev.period ?? "未知"}），worker 或数据源可能异常，请检查 Altare 日志。`);
  } else if (ev.type === "recovered") {
    console.log(`[worker] recovered at period ${ev.period}`);
    await sendAlert(`✅ 星枢推送已恢复：第 ${ev.period} 期已播报。`);
  }
}

async function kvGet(key) {
  const r = await fetch(`${KV.url}/v1/ns/${KV.ns}/values/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${KV.token}` }, signal: AbortSignal.timeout(5000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`KV get ${key} HTTP ${r.status}`);
  return r.text();
}
async function kvPut(key, value) {
  const r = await fetch(`${KV.url}/v1/ns/${KV.ns}/values/${encodeURIComponent(key)}`, {
    method: "PUT", headers: { Authorization: `Bearer ${KV.token}` },
    body: value, signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`KV put ${key} HTTP ${r.status}`);
}

// 启动时从 KV 恢复状态/配置到本地文件，notify.js 无需感知 KV
async function hydrate() {
  if (!KV) { console.log("[worker] no KV configured, using local state files"); return; }
  try {
    const [state, config, ledger] = await Promise.all([kvGet("notify_state"), kvGet("push_config"), kvGet("ledger")]);
    if (state) fs.writeFileSync(STATE_FILE, state);
    if (config) fs.writeFileSync(CONFIG_FILE, config);
    if (ledger) fs.writeFileSync(LEDGER_FILE, ledger);
    console.log(`[worker] state restored from KV (state=${!!state} config=${!!config})`);
  } catch (e) { console.warn("[worker] KV restore failed, using local files:", e.message); }
}

const persisted = new Map();
async function persist() {
  if (!KV) return;
  for (const [key, file] of [["notify_state", STATE_FILE], ["push_config", CONFIG_FILE], ["ledger", LEDGER_FILE]]) {
    try {
      const value = fs.readFileSync(file, "utf8");
      if (persisted.get(key) === value) continue;
      await kvPut(key, value);
      persisted.set(key, value);
      if (key === "ledger") {
        try { await syncLedger(JSON.parse(value).entries || []); }
        catch (e) { console.warn("[worker] ledger pg sync:", e.message); }
      }
    } catch (e) { console.warn(`[worker] KV persist ${key} failed:`, e.message); }
  }
}

function runNotify() {
  if (running) return;
  running = true;
  const child = spawn(process.execPath, ["notify.js"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { process.stdout.write(d); out += d; });
  child.stderr.on("data", (d) => { process.stderr.write(d); out += d; });
  const killer = setTimeout(() => child.kill("SIGKILL"), 60000);
  child.on("exit", async (code) => {
    clearTimeout(killer);
    running = false;
    lastNotifyAt = new Date().toISOString();
    lastResult = code === 0 ? "ok" : `exit ${code}`;
    await handleMonitorEvent(monitor.observe(out));
    await persist();
  });
  child.on("error", (e) => { clearTimeout(killer); running = false; lastResult = e.message; });
}

// 健康检查端点（Altare web 进程需要监听 $PORT；也方便外部探活）
const port = Number(process.env.PORT || 8080);
http.createServer(async (req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, worker: "telegram-notify", lastNotifyAt, lastResult, kv: !!KV,
      lastPeriod: monitor.lastPeriod, paused: monitor.paused, alerted: monitor.alerted }));
  } else if (req.url === "/api/status") {
    // 只读状态：真实推送配置 + 账本汇总 + 数据层统计（供工作台页面展示，无敏感信息）
    let config = null, ledgerSummary = null;
    try { config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch {}
    try {
      const { createLedger } = await import("./ledger.js");
      const led = createLedger({
        load: async () => { try { return JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8")); } catch { return { version: 1, entries: [] }; } },
        save: async () => {},
      });
      ledgerSummary = await led.summary();
    } catch {}
    let db = null;
    try { db = await dbStats(); } catch {}
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, lastPeriod: monitor.lastPeriod, paused: monitor.paused,
      alerted: monitor.alerted, lastNotifyAt, config, ledger: ledgerSummary, db }));
  } else if (req.url.startsWith("/api/draws")) {
    const u = new URL(req.url, "http://x");
    const draws = await getDraws(Number(u.searchParams.get("limit") || 0), u.searchParams.get("since"));
    res.writeHead(200, cors);
    res.end(JSON.stringify({ count: draws.length, draws }));
  } else if (req.url === "/api/audit") {
    res.writeHead(200, cors);
    res.end(JSON.stringify(auditDraws(await getDraws(0))));
  } else if (req.url === "/api/meta") {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ service: "xingshu-orbit-datahub", version: "8.0-merged",
      endpoints: ["/api/draws?limit=N&since=NBR", "/api/audit", "/api/status", "/health"],
      probability: probabilityTable() }));
  } else if (req.url === "/api/algorithms") {
    const now = Date.now();
    if (!globalThis.__algoCache || now - globalThis.__algoCache.at > 60000) {
      const { predictAll } = await import("./algorithms.js");
      const history = await getDraws(500);
      globalThis.__algoCache = { at: now, data: await predictAll(history) };
    }
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, ...globalThis.__algoCache.data }));
  } else { res.writeHead(404, cors); res.end(JSON.stringify({ ok: false })); }
}).listen(port, "0.0.0.0", () => console.log(`[worker] health on :${port}`));

async function collect() {
  try {
    const helpDraws = await fetchDrawsHelp(20);
    let yuDraws = [];
    if (process.env.YU28_API_KEY) {
      try { yuDraws = await fetchDrawsYu28(20, process.env.YU28_API_KEY); }
      catch (e) { console.warn("[collector] yu28:", e.message); }
    }
    const arb = arbitrate(helpDraws, yuDraws);
    if (arb.conflicts.length) console.warn("[collector] CONFLICTS:", JSON.stringify(arb.conflicts.map(c => c.nbr)));
    const all = [...arb.confirmed, ...arb.single];
    const cont = continuityCheck(all);
    if (!cont.ok) console.warn("[collector] gaps in last20:", JSON.stringify(cont.gaps));
    const n = await upsertDraws(all);
    if (n) console.log(`[collector] upserted ${n} draws (confirmed=${arb.stats.confirmed} single=${arb.stats.single} conflict=${arb.stats.conflicts})`);
  } catch (e) { console.warn("[collector]", e.message); }
}

await hydrate();
console.log(`[worker] polling every ${POLL_MS / 1000}s`);
runNotify();
setInterval(runNotify, POLL_MS);
collect();
setInterval(collect, 60 * 1000);
