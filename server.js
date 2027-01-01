// server.js — Altare 部署入口：HTTP 静态站点 + 内置 2 分钟数据循环
// 一个进程替代 GitHub Actions（定时）+ GitHub Pages（静态托管）+ notify 推送
// 部署平台：Altare App Hosting / Bot Hosting（Always Free: 4GB RAM / 125% CPU）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const PORT = Number(process.env.PORT || 3000);
const ROOT = process.cwd();
const SITE = path.join(ROOT, "site");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".css": "text/css",
};

// ---- 静态站点服务（数据文件每轮重写，禁缓存保证最新） ----
function serve(req, res) {
  let p;
  try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); }
  catch { res.writeHead(400); return res.end("bad request"); }
  if (p === "/" || p === "") p = "/index.html";
  // 路径安全：禁止跳出 site/
  const file = path.join(SITE, path.normalize(p).replace(/^(\.\.[\/\\])+/, ""));
  if (!file.startsWith(SITE)) { res.writeHead(403); return res.end("forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "application/json" }); return res.end('{"error":"not_found"}'); }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(data);
  });
}

// ---- 2 分钟循环：build（抓数据+算算法）→ notify（Telegram 播报） ----
let busy = false, lastOk = null, cycles = 0, errors = 0;
async function cycle() {
  if (busy) return;
  busy = true;
  const env = { ...process.env };
  try {
    await run("node", ["build.js"], { cwd: ROOT, env, timeout: 110000 });
    await run("node", ["notify.js"], { cwd: ROOT, env, timeout: 60000 });
    lastOk = new Date().toISOString();
    cycles++;
  } catch (e) {
    errors++;
    console.error("[cycle]", new Date().toISOString(), e.stderr || e.message);
  }
  busy = false;
}

// ---- 健康检查端点 ----
function health(res) {
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({
    ok: true,
    service: "pc28-quant",
    cycles, errors, lastOk,
    nextIn: busy ? "running" : "scheduled",
    at: new Date().toISOString(),
  }));
}

const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p === "/health" || p === "/api/health-server") return health(res);
  serve(req, res);
});

server.listen(PORT, () => {
  console.log(`[pc28-quant] listening on :${PORT}`);
  // 启动即跑一轮，然后每 2 分钟
  cycle();
  setInterval(cycle, 120000);
});
