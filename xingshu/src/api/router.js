// 只读 API：健康/状态/开奖/审计/概率表/算法矩阵（无敏感信息，CORS 开放）
import { config, paths, DEFAULT_PUSH_CONFIG } from "../core/config.js";
import { readJson, writeJson } from "../core/http.js";
import crypto from "node:crypto";
import { allAlgorithms } from "../algorithms/registry.js";
import { getDraws, auditDraws, probabilityTable, dbStats } from "../data/store.js";
import { predictAll } from "../algorithms/registry.js";
import { ledger } from "../services/broadcast.js";
import { bothPlans } from "../services/plan.js";
import { fetchForecast } from "../algorithms/forecast.js";
import { novaReport, sgReport } from "../algorithms/nova.js";
import { recentHits } from "../services/hits.js";

let algoCache = null;
const _c={}; async function cached(key,ms,fn){const n=Date.now();if(_c[key]&&n-_c[key].at<ms)return _c[key].data;const d=await fn();_c[key]={at:n,data:d};return d;}

export function createRouter(state) {
  return async (req, res) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Content-Type": "application/json" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const send = (code, obj) => { res.writeHead(code, cors); res.end(JSON.stringify(obj)); };
    try {
      const url = new URL(req.url, "http://x");
      switch (url.pathname) {
        case "/":
        case "/health":
          return send(200, { ok: true, service: "xingshu", version: "9.0", lastNotifyAt: state.lastNotifyAt,
            lastResult: state.lastResult, kv: !!config.kv, lastPeriod: state.monitor.lastPeriod,
            paused: state.monitor.paused, alerted: state.monitor.alerted });
        case "/api/status": {
          let ledgerSummary = null, db = null;
          try { ledgerSummary = await ledger.summary(); } catch {}
          try { db = await dbStats(); } catch {}
          return send(200, { ok: true, lastPeriod: state.monitor.lastPeriod, paused: state.monitor.paused,
            alerted: state.monitor.alerted, lastNotifyAt: state.lastNotifyAt,
            config: readJson(paths.pushConfig, { ...DEFAULT_PUSH_CONFIG }), ledger: ledgerSummary, db });
        }
        case "/api/draws": {
          const draws = await getDraws(Number(url.searchParams.get("limit") || 0), url.searchParams.get("since"));
          return send(200, { count: draws.length, draws });
        }
        case "/api/audit":
          return send(200, auditDraws(await getDraws(0)));
        case "/api/meta":
          return send(200, { service: "xingshu", version: "9.0",
            endpoints: ["/api/draws?limit=N&since=NBR", "/api/audit", "/api/status", "/api/algorithms", "/health"],
            probability: probabilityTable() });
        case "/api/algorithms": {
          const now = Date.now();
          if (!algoCache || now - algoCache.at > 60000)
            algoCache = { at: now, data: await predictAll(await getDraws(500)) };
          return send(200, { ok: true, ...algoCache.data });
        }
        case "/api/plan":
          return send(200, { ok: true, ...(await cached("plan",60000,bothPlans)) });
        case "/api/forecast":
          return send(200, { ok: true, ...(await cached("forecast",30000,()=>fetchForecast(10))) });
        case "/api/nova": {
          return send(200, { ok: true, ...(await cached("nova",60000,async()=>{
            const draws = await getDraws(3000);
            const rows = [...draws].reverse().map(d => ({ ...d, combination: d.combo }));
            return { nql: novaReport(rows, rows.slice(0, 60)), sg3: sgReport(rows, rows.slice(0, 60), null, null) };
          })) });
        }
        case "/api/audit-algorithms": {
          const { runAudit } = await import("../algorithms/audit.js");
          const now = Date.now();
          if (!globalThis.__auditCache || now - globalThis.__auditCache.at > 3600000)
            globalThis.__auditCache = { at: now, data: runAudit(await getDraws(3000), { window: 100, evalLast: 150 }) };
          return send(200, { ok: true, ...globalThis.__auditCache.data });
        }
        case "/api/hits":
          return send(200, { ok: true, ...(await recentHits(Math.min(100, Number(url.searchParams.get("limit") || 50)))) });
        case "/api/push-config": {
          if (req.method !== "POST") return send(405, { ok: false });
          let body = ""; for await (const c of req) body += c;
          const { initData, algoId, enabled, sections } = JSON.parse(body || "{}");
          // Telegram Mini App initData 验签 + 仅机主
          const params = new URLSearchParams(initData || "");
          const hash = params.get("hash"); params.delete("hash");
          const check = [...params.entries()].sort().map(([k,v]) => k+"="+v).join("\n");
          const secret = crypto.createHmac("sha256", "WebAppData").update(config.telegram.token).digest();
          const calc = crypto.createHmac("sha256", secret).update(check).digest("hex");
          if (!hash || calc !== hash) return send(401, { ok: false, error: "bad initData" });
          const user = JSON.parse(params.get("user") || "{}");
          if (String(user.id) !== String(config.telegram.chatId)) return send(403, { ok: false, error: "owner only" });
          const cfg = readJson(paths.pushConfig, { ...DEFAULT_PUSH_CONFIG });
          if (algoId != null) {
            if (algoId !== "vote" && algoId !== "off" && !allAlgorithms().some(a => a.id === algoId))
              return send(400, { ok: false, error: "unknown algo" });
            cfg.algoId = algoId;
          }
          if (enabled != null) cfg.enabled = !!enabled;
          if (sections) for (const k of ["official","astradual","quantcore"]) if (k in sections) cfg[k] = !!sections[k];
          writeJson(paths.pushConfig, cfg);
          return send(200, { ok: true, config: cfg });
        }
        default:
          return send(404, { ok: false });
      }
    } catch (e) { return send(500, { ok: false, error: e.message }); }
  };
}
