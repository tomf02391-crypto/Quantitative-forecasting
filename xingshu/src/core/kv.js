// Altare KV 持久化：去重状态/推送配置/账本跨部署不丢
import fs from "node:fs";
import { config, paths } from "./config.js";
import { syncLedger } from "../data/store.js";

const FILES = [["notify_state", paths.state], ["push_config", paths.pushConfig], ["ledger", paths.ledger]];
const persisted = new Map();

async function kvGet(key) {
  const r = await fetch(`${config.kv.url}/v1/ns/${config.kv.ns}/values/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${config.kv.token}` }, signal: AbortSignal.timeout(5000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`KV get ${key} HTTP ${r.status}`);
  return r.text();
}
async function kvPut(key, value) {
  const r = await fetch(`${config.kv.url}/v1/ns/${config.kv.ns}/values/${encodeURIComponent(key)}`, {
    method: "PUT", headers: { Authorization: `Bearer ${config.kv.token}` },
    body: value, signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`KV put ${key} HTTP ${r.status}`);
}

export async function hydrate() {
  if (!config.kv) { console.log("[kv] no KV configured, using local state files"); return; }
  try {
    const values = await Promise.all(FILES.map(([k]) => kvGet(k)));
    FILES.forEach(([, file], i) => { if (values[i]) fs.writeFileSync(file, values[i]); });
    console.log(`[kv] state restored (state=${!!values[0]} config=${!!values[1]} ledger=${!!values[2]})`);
  } catch (e) { console.warn("[kv] restore failed, using local files:", e.message); }
}

export async function persist() {
  if (!config.kv) return;
  for (const [key, file] of FILES) {
    try {
      const value = fs.readFileSync(file, "utf8");
      if (persisted.get(key) === value) continue;
      await kvPut(key, value);
      persisted.set(key, value);
      if (key === "ledger") {
        try { await syncLedger(JSON.parse(value).entries || []); }
        catch (e) { console.warn("[kv] ledger pg sync:", e.message); }
      }
    } catch (e) { console.warn(`[kv] persist ${key} failed:`, e.message); }
  }
}
