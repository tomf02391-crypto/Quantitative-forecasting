// 带超时与重试的 fetch；JSON 文件读写
import fs from "node:fs";

export async function retryFetch(url, opt = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, { ...opt, signal: AbortSignal.timeout(8000) }); }
    catch (e) { if (i === tries - 1) throw e; await new Promise(r => setTimeout(r, 800 * (i + 1))); }
  }
}
export function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; }
}
export function writeJson(p, data) { fs.writeFileSync(p, JSON.stringify(data)); }
export const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
