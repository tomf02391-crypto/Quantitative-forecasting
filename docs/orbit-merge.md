# 星枢 Orbit v8 合并说明（xingshu-mail → Quantitative-forecasting）

合并方式：不引入 Python 服务，把 Orbit 的数据服务语义移植到 Altare Node worker + Postgres，
前端作为独立页面接入同一数据中心。

- `site/orbit.html`：Orbit v8 星轨引擎前端（原 xingshu-mail index.html），
  HUB.BASE 指向 https://pc28-notify.go.altare.global，数据中心优先、自动降级直连。
  主工作台侧边栏新增「Orbit 星轨引擎」入口。
- worker 新增只读接口（语义对齐原 server.py）：
  - `GET /api/draws?limit=N&since=NBR` 开奖升序（Postgres draws 表）
  - `GET /api/audit` 完整性审计：缺期、和值/形态自洽、和值分布卡方（df=27，临界 40.1）
  - `GET /api/meta` 服务信息 + 枚举概率表（单一真相源）
  - 原有 `/api/status`、`/health` 不变
- `docs/datahub.md`：原 DATAHUB 三层校验设计文档（L1 校验/L2 仲裁/L3 审计），
  其中 L1/L2 已由 collector.js 实现，L3 由 /api/audit 实现。
- `docs/research/`：Orbit 研究脚本与结果 JSON 存档。
- 未合并：Python server.py/datahub、Vercel relay（api/relay.js）、orbit-relay，
  因 Altare worker 已覆盖采集/仲裁/落库/API，引入会造成双写与双推送。

## 完整合并（2027-01-02 追加）
Orbit 项目全部源码已进入仓库 `orbit/` 目录（前端、Python 服务、Vercel 中继、研究、测试），
说明见 `orbit/MERGE.md`。线上仍以 Altare worker 为唯一运行服务。
