# 星枢 Xingshu v9 · PC28 量子决策台

Quantitative-forecasting + 星枢 Orbit v8 全面重构的全新项目：28 个算法统一注册表、双源仲裁数据层、实时 Telegram 推送、播报账本、新设计 UI。

## 运行

```bash
npm install
TG_BOT_TOKEN=... TG_CHAT_ID=... DATABASE_URL=... YU28_API_KEY=... npm start
npm test
```

环境变量：`TG_BOT_TOKEN` `TG_CHAT_ID`（必填）、`DATABASE_URL`（Postgres）、`YU28_API_KEY`（双源仲裁）、`KV_URL/KV_NAMESPACE/KV_TOKEN`（Altare KV）、`PORT` `POLL_SECONDS`。

## API

`/health` `/api/status` `/api/draws?limit&since` `/api/audit` `/api/meta` `/api/algorithms`

## Bot 指令（机主私聊）

`/set official,astradual,quantcore` `/off` `/on`

架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。诚实基准：杀组 76.9%、双组 53.8%（分布先验），不构成投注建议。
