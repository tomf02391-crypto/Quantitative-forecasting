# 星枢 PC28 统一架构（2027-01-02 重构）

两个项目（Quantitative-forecasting + 星枢 Orbit v8）合并为一个系统、一个仓库、一个线上服务。

## 总览

```
数据源 yu28.org ─┐
                 ├─ collector.js 双源仲裁 ─ Postgres draws（唯一真相源）
数据源 pc28.help ┘        │                        │
                          │              ┌─────────┼──────────┐
官方预测 pc28.help ─ notify.js 播报 ─ 账本 ledger（KV+Postgres）─ 日报
                          │                        │
算法层 algorithms.js ────┴─ /api/algorithms        │
  ├─ 官方四项 / AstraDual 双轨 / QuantCore（engine.js 赔率 EV）
  ├─ NQL 在线学习 / SG-3 三票（nova.js）
  ├─ Orbit 25 算法（algorithms-orbit.js，结构保护）
  └─ 结构先验基线（固定杀大单 76.9% / 双组 53.8%）
                          │
        Altare worker（唯一常驻服务，10s 轮询）
          ├─ Telegram 推送（鉴权指令 /set /off /on，漏推告警 alert.js）
          ├─ 只读 API：/health /api/status /api/draws /api/audit /api/meta /api/algorithms
          └─ KV：去重状态 / 推送配置 / 账本快照
                          │
前端 GitHub Pages：site/app.html（新 UI）· site/index.html（旧工作台）· site/orbit.html（Orbit 引擎）
GitHub：只存代码 + CI（测试/gitleaks）+ 静态站构建
```

## 模块职责

| 模块 | 职责 |
|---|---|
| worker.js | 常驻进程：轮询调度、采集调度、HTTP API、KV 持久化 |
| notify.js | 单次播报：官方预测变化检测、Bot 指令（机主鉴权）、账本记账/结算、日报 |
| collector.js | 双源抓取、L1 校验、L2 仲裁、连续性、回填计划 |
| store.js | Postgres 数据层、概率表、L3 审计、draws 查询 |
| ledger.js | 播报账本、命中判定、模拟盈亏、日报/回撤 |
| algorithms.js | 算法注册表：统一 predict(history) 接口与元数据 |
| algorithms-orbit.js | Orbit 25 算法纯函数移植（结构保护） |
| nova.js | NQL / SG-3 |
| engine.js | QuantCore 赔率/EV/Kelly 计划 |
| forecast.js | AstraDual 双轨 |
| alert.js | 漏推自检（8 分钟无新期号告警） |
| backtest.js | 严格走步回测（基准 76.9%/53.8%） |
| orbit/ | Orbit 原项目全部源码存档（Python/Vercel/研究/测试） |

## 原则

1. **单一真相源**：开奖只认 Postgres draws（双源仲裁后）；概率只认枚举表。
2. **单一推送者**：只有 Altare worker 发 Telegram，杜绝双推。
3. **算法统一接口**：所有算法 predict(history)→{kill,pair,confidence}，可回测、可影子、可投票。
4. **诚实基准**：杀组 76.9%、双组 53.8% 为分布基线；命中率必须带样本量；模拟盈亏注明口径。
5. **免费额度内运行**：Altare Free + GitHub Pages/Actions，不引入付费服务。
6. **密钥只进环境变量**：仓库公开，token/key 永不入库。
