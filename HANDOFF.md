# PC28 量子决策台 · DeepSeek Harness 接管交接书

## 一句话现状

纯静态项目，已全自动运行，**无需本地开机**：GitHub Actions 每 5 分钟抓数据 → 提交 → GitHub Pages 发布；Telegram Bot 由 Altare App Hosting 上的常驻 worker（worker.js，每 10 秒查一次）按官方预测更新实时播报，去重状态存 Altare KV。Altare app 必须关掉 auto-deploy（或 Ask me first）：build 的 data commit 每 5 分钟推 main，自动部署会反复重启 worker。**不要把推送改回 cron 触发**：schedule 最短 5 分钟且经常延迟/丢弃（实测曾断档近 1 小时、漏 17 期），开奖周期只有 3.5 分钟。Cloudflare 侧已全部清空（只剩灰云 DNS CNAME）。

## 关键地址与标识

| 项 | 值 |
|---|---|
| 线上工作台 | https://pc28yc.cc.cd/ |
| GitHub 仓库 | `tomf02391-crypto/Quantitative-forecasting`（public，main 分支） |
| GitHub Pages | workflow 部署，自定义域 `pc28yc.cc.cd`，强制 HTTPS |
| Bot | `@XingshusfBot`（星枢预测 · PC28 决策台，chat_id 见 Altare 环境变量 TG_CHAT_ID） |
| 算法名 | 星枢双轨算法 AstraDual；QuantCore v2.0 |
| 数据源 | `yu28.org`（需 Key）+ `pc28.help`（免 Key、CORS） |

## Secrets（已存在仓库 Settings → Actions → Secrets，无需重填）

- `YU28_API_KEY`
- `TG_BOT_TOKEN`
- `TG_CHAT_ID`

DHCP 凭据不要写进仓库文件；本地跑 `node build.js` 时才用环境变量传。

## 文件职责

```
build.js        每 2 分钟抓取：yu28 kj 增量 + 20 个 pc28.help 接口 + 预生成 forecast.json，
                写出 site/db.json 与 site/api/*.json，再由 workflow commit & deploy-pages
engine.js       纯计算内核（999 条件归一、EV Oracle、凯利 1/4、走步闸门、Triple Gate）
forecast.js     星枢双轨快报（/api/sha + /api/sz → 🀄组/🀄杀/❌ 三态），浏览器与 Node 共用
notify.js       Telegram 推送单次检查：以 /api/preview.json 的 predictionNext 为准去重，更新即播报
worker.js       Altare 常驻进程：每 10 秒跑一次 notify.js，状态/配置存 Altare KV，/health 探活
Procfile        Altare 启动命令 web: node worker.js
site/index.html v3 设计：桌面三栏（64px 图标轨 + 212px 侧栏 + 双栏主区）/
                手机单列卡流 + 6 页签底栏 + 「更多」抽屉；9 个界面
site/engine.js  engine.js 的浏览器副本（process.env 做了 typeof 保护）
site/forecast.js forecast.js 副本
site/favicon.png 星枢头像（与 Bot 头像同源）
site/db.json    全量 3000+ 期开奖库
site/api/*.json 静态接口：health/draws/overview/diag/plan*/ev_*/yu28/pc28help/forecast
.github/workflows/build.yml  每 5 分钟建站 + deploy-pages（不含推送）
```

## 9 个界面

`home` 总览驾驶舱 / `forecast` 星枢预测 / `signal` 下注信号台 / `lab` 赔率实验室 / `sha` 官方杀组 / `draws` 开奖流水 / `suite` 数据全景 / `health` 数据体检 / `guide` 算法手册

支持 `#pg-<name>` hash 直达，如 `https://pc28yc.cc.cd/#pg-forecast`。

## 本地开发流程

```bash
cd /root/workspace/pc28-github/repo_root
npm test                                   # 单测
YU28_API_KEY=<key> node build.js           # 刷新静态数据（可选）
python3 -m http.server 8080 --directory site
```

改前端直接编辑 `site/index.html`；若改 `engine.js` 需同步 `cp engine.js site/engine.js`；改 `forecast.js` 需同步 `cp forecast.js site/forecast.js`。

推送后 Actions 自动跑并部署，约 1 分钟生效。

## 口径备忘

- 999 条件归一（排除 000），`num_0` 单列 `full_1000`
- 三闸门：`ev_per_unit ≥ 0.02` ∧ `oos_bets ≥ 300` ∧ `oos_roi_pct > 0` ∧ `stake > 0`，按 EV 降序取前 3
- 凯利 1/4 + 单注 ≤ 本金 2% + ≤ 300，本金 10000
- 播报去重 key = 官方 `predictionNext` 期号 + 四项预测内容，不变则不推

## 已知约束

- 本地手机网络到 Cloudflare 边缘 IP 会被 TLS reset；验证线上用 **Cloudflare URL Scanner**（`POST /client/v4/accounts/{A}/urlscanner/v2/scan` → 取 `task.screenshotURL`）
- Cloudflare 账号只作灰云 DNS，勿再创建 Worker/KV（曾触发免费 KV 每日 429 告警）
- 旧仓库 `PC28-data-source-interface` 是哥哥另一个还在跑的 Telegram 推送项目，**不要改动**
- GitHub Actions 与本地 rebase 会并发改 `site/api/*.json` 与 `site/db.json`，提交前先 `git pull --rebase origin main`，冲突时 `git checkout --theirs site/api/ site/db.json`
