# 合并说明：xingshu-mail（星枢 Orbit v8）→ Quantitative-forecasting

2027-01-02 两项目合并为一个仓库。本目录保留 Orbit 项目全部源码：
前端 index.html、Python 服务（server.py/run_all.py/serve_ui.py/orbit-relay.py）、
Vercel 中继（api/relay.js、vercel.json、orbit-relay-worker.js）、
研究脚本与结果（research/）、全部测试。

线上运行形态（统一真相源，避免双写双推）：
- 采集/仲裁/落库/推送/API 由 Altare Node worker 承担（collector.js + store.js + notify.js），
  对应 Orbit 的 datahub + server.py 语义：/api/draws、/api/audit、/api/meta、/api/status。
- Orbit 前端线上版在 site/orbit.html，HUB 指向 Altare 数据中心；本目录 index.html 为源码存档（HUB 已同步指向线上）。
- Python 服务保留为本地可选运行方式。注意：原包缺 datahub.py / analyze.py，
  server.py 与 run_all.py 单独运行会因缺模块失败；其职责已由 worker 实现。
- Orbit 的 .mjs 测试依赖 Windows 版 Chromium 硬编码路径（AppData/Local/ms-playwright），
  在 Linux/CI 环境需设 ORBIT_CHROME 或改路径后运行；test_datahub.mjs 无服务时自动跳过。
- 含密钥的升级说明文件未入库（公开仓库），密钥只放 Altare/GitHub 环境变量。
