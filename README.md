# 星枢预测 · PC28 量子决策台

> 完整交接与运行口径见 [HANDOFF.md](./HANDOFF.md)


纯静态部署：GitHub Pages 托管 UI + JSON，GitHub Actions 每 5 分钟从 yu28.org 官方接口抓开奖、算 EV/信号、提交静态文件；Telegram 推送由 Altare 常驻 worker 每 10 秒检查、更新即发（见 worker.js；Altare 需关 auto-deploy 并设 TG_BOT_TOKEN/TG_CHAT_ID，KV 可选但推荐）。**零 KV、零 Cloudflare 依赖、零服务器。**

## 部署步骤

1. 新建 GitHub 仓库 `pc28-quant`，把本目录推上去：
   ```bash
   git init && git add . && git commit -m "init"
   git remote add origin https://github.com/<你的用户名>/pc28-quant.git
   git push -u origin main
   ```
2. Settings → Secrets and variables → Actions → New repository secret：
   - Name: `YU28_API_KEY`
   - Value: 你的 `yu28_...` 密钥
3. Settings → Pages → Build and deployment → Source: **GitHub Actions**
   （或者 Source: Deploy from a branch → `main` / `/docs`；本仓库已用 Actions 提交到 `pages/`，如用分支方式请加一个 `.nojekyll`）
4. 在 Actions 里手动跑一次 `PC28 Quant Build`（workflow_dispatch），随后每 5 分钟自动运行。

## 静态 API 契约（与旧 Worker 完全兼容）

| 路径 | 内容 |
|---|---|
| `./api/health.json` | 服务状态、样本量、同步 meta |
| `./api/draws.json` | 近 300 期开奖（倒序） |
| `./api/overview.json` | 期号、χ²、双盘计划 |
| `./api/diag.json` | 数据体检 |
| `./api/plan.json` / `plan_pc28.json` / `plan_pc28_high.json` | 下注计划 |
| `./api/ev_pc28.json` / `ev_pc28_high.json` | 全市场 EV 表 |
| `./api/yu28.json` | 官方杀组/双组/单双/大小 + 杀组大厅 Top10 |

## 本地运行

```bash
YU28_API_KEY=yu28_xxx node build.js
python3 -m http.server 8080 --directory pages
```

## 星枢 Orbit v8（已合并）

`orbit/` 目录为 xingshu-mail 项目全部源码（前端星轨引擎、Python 数据服务、Vercel 中继、研究与测试），
2027-01-02 与本项目合并为一个仓库。线上运行以 Altare worker 为唯一服务：
Orbit 前端在 `site/orbit.html`，数据接口 `/api/draws`、`/api/audit`、`/api/meta`、`/api/status`
由 worker + Postgres 提供。详见 `orbit/MERGE.md` 与 `docs/orbit-merge.md`。
