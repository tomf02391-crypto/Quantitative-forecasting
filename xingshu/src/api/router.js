// 只读 API：健康/状态/开奖/审计/概率表/算法矩阵（无敏感信息，CORS 开放）
import { config, paths, DEFAULT_PUSH_CONFIG } from "../core/config.js";
import { readJson } from "../core/http.js";
import { getDraws, auditDraws, probabilityTable, dbStats } from "../data/store.js";
import { predictAll } from "../algorithms/registry.js";
import { ledger } from "../services/broadcast.js";
import { bothPlans } from "../services/plan.js";
import { fetchForecast } from "../algorithms/forecast.js";
import { novaReport, sgReport } from "../algorithms/nova.js";
import { recentHits } from "../services/hits.js";

let algoCache = null;

export function createRouter(state) {
  return async (req, res) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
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
          return send(200, { ok: true, ...(await bothPlans()) });
        case "/api/forecast":
          return send(200, { ok: true, ...(await fetchForecast(10)) });
        case "/api/nova": {
          const draws = await getDraws(3000);
          const rows = [...draws].reverse().map(d => ({ ...d, combination: d.combo }));
          return send(200, { ok: true, nql: novaReport(rows, rows.slice(0, 60)),
                             sg3: sgReport(rows, rows.slice(0, 60), null, null) });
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
        default:
          return send(404, { ok: false });
      }
    } catch (e) { return send(500, { ok: false, error: e.message }); }
  };
}
