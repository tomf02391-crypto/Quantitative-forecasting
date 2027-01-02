// 配置：全部来自环境变量，密钥永不入库
import path from "node:path";

export const config = {
  port: Number(process.env.PORT || 8080),
  pollMs: Number(process.env.POLL_SECONDS || 10) * 1000,
  collectMs: 60 * 1000,
  telegram: { token: process.env.TG_BOT_TOKEN || "", chatId: process.env.TG_CHAT_ID || "" },
  yu28Key: process.env.YU28_API_KEY || "",
  kv: process.env.KV_URL && process.env.KV_NAMESPACE && process.env.KV_TOKEN
    ? { url: process.env.KV_URL.replace(/\/$/, ""), ns: process.env.KV_NAMESPACE, token: process.env.KV_TOKEN }
    : null,
  dataDir: process.env.DATA_DIR || process.cwd(),
  helpApi: "https://pc28.help/api",
  planUrl: "https://pc28yc.cc.cd/api/plan_pc28_high.json",
  siteUrl: "https://pc28yc.cc.cd/",
};
export const paths = {
  state: path.join(config.dataDir, "site", ".notify_state.json"),
  pushConfig: path.join(config.dataDir, "push_config.json"),
  ledger: path.join(config.dataDir, "ledger.json"),
  planLocal: path.join(config.dataDir, "site", "api", "plan_pc28_high.json"),
};
export const DEFAULT_PUSH_CONFIG = { official: true, astradual: true, quantcore: true, enabled: true, algoId: "vote" };
export const PUSH_KEYS = ["official", "astradual", "quantcore"];
