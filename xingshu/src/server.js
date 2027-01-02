// 星枢 Xingshu v9 — 唯一常驻服务入口
// 调度：播报检查（10s）+ 双源采集（60s）+ 只读 API + 漏推自检
import http from "node:http";
import { config } from "./core/config.js";
import { hydrate, persist } from "./core/kv.js";
import { broadcastOnce } from "./services/broadcast.js";
import { collectOnce } from "./services/collect.js";
import { recentHits } from "./services/hits.js";
import { sendText, tg } from "./services/telegram.js";
import { PushMonitor } from "./services/alert.js";
import { createRouter } from "./api/router.js";

// Mini App 菜单按钮（算法切换在 Mini App 里操作）
tg("setChatMenuButton", { menu_button: { type: "web_app", text: "星枢", web_app: { url: config.siteUrl } } })
  .then(() => console.log("[server] miniapp menu button set")).catch(e => console.warn("[server] menu button:", e.message));
const state = { lastNotifyAt: null, lastResult: "starting", monitor: new PushMonitor() };
let running = false;

async function handleMonitorEvent(ev) {
  if (!ev) return;
  if (ev.type === "stale") {
    console.warn(`[server] STALE: no new period for ${ev.staleMinutes}m (last=${ev.period})`);
    await sendText(`⚠️ 星枢推送自检：已 ${ev.staleMinutes} 分钟没有新期号播报（最后一期 ${ev.period ?? "未知"}），服务或数据源可能异常，请检查 Altare 日志。`).catch(() => {});
  } else if (ev.type === "recovered") {
    console.log(`[server] recovered at period ${ev.period}`);
    await sendText(`✅ 星枢推送已恢复：第 ${ev.period} 期已播报。`).catch(() => {});
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const r = await broadcastOnce();
    state.lastResult = r.status;
    const text = r.status === "paused" ? "推送已暂停"
      : r.period ? `已静默播报 ${r.period}` : "";
    await handleMonitorEvent(state.monitor.observe(text));
  } catch (e) {
    state.lastResult = e.message;
    console.error("[server] broadcast:", e.message);
    await handleMonitorEvent(state.monitor.check());
  } finally {
    running = false;
    state.lastNotifyAt = new Date().toISOString();
    await persist();
  }
}

http.createServer(createRouter(state))
  .listen(config.port, "0.0.0.0", () => console.log(`[server] xingshu v9 on :${config.port}`));

await hydrate();
console.log(`[server] polling every ${config.pollMs / 1000}s`);
tick();
setInterval(tick, config.pollMs);
collectOnce();
setInterval(collectOnce, config.collectMs);
// 真实命中后台预计算：每60秒热缓存，页面秒开且不差期
recentHits(50).catch(()=>{});
setInterval(()=>recentHits(50).catch(()=>{}), 60000);
