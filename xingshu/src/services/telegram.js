// Telegram Bot 通道：发送、指令读取（仅机主私聊有效）
import { config } from "../core/config.js";
import { retryFetch } from "../core/http.js";

export async function tg(method, body) {
  const r = await retryFetch(`https://api.telegram.org/bot${config.telegram.token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`TG ${method}: ${j.description || j.error_code}`);
  return j.result;
}
export async function sendText(text, html = false) {
  if (!config.telegram.token || !config.telegram.chatId) return;
  await tg("sendMessage", {
    chat_id: config.telegram.chatId, text,
    ...(html ? { parse_mode: "HTML", disable_web_page_preview: true } : {}),
  });
}
// 指令鉴权：只认机主本人私聊，其余一律忽略
export function isOwnerCommand(update, ownerChatId) {
  const msg = update && update.message;
  if (!msg || !ownerChatId) return false;
  return String(msg.chat && msg.chat.id) === String(ownerChatId)
      && String(msg.from && msg.from.id) === String(ownerChatId);
}
export async function fetchUpdates(offset) {
  const r = await retryFetch(`https://api.telegram.org/bot${config.telegram.token}/getUpdates?offset=${offset}&limit=30`);
  const d = await r.json();
  return d.ok && Array.isArray(d.result) ? d.result : [];
}
