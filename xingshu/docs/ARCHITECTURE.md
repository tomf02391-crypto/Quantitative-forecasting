# 星枢 Xingshu v9 架构

Quantitative-forecasting 与星枢 Orbit v8 拆碎重构的全新项目。旧项目全部能力保留，代码按职责分层重组。

## 分层

```
xingshu/
├── src/
│   ├── server.js            唯一常驻入口：调度 + API + 自检
│   ├── core/                基础设施（无业务）
│   │   ├── config.js        环境变量配置，密钥只进 env
│   │   ├── http.js          超时重试 fetch / JSON 读写
│   │   └── kv.js            Altare KV 持久化（状态/配置/账本）
│   ├── data/                数据层
│   │   ├── collector.js     双源采集 yu28+pc28.help、L1校验、L2仲裁
│   │   └── store.js         Postgres 真相源、L3审计、概率表
│   ├── algorithms/          算法层（统一 predict(history) 接口）
│   │   ├── registry.js      28 算法注册表 + 投票 + 诚实基准
│   │   ├── orbit.js         Orbit 25 算法原公式（结构保护）
│   │   ├── nova.js          NQL 在线学习 / SG-3 三票
│   │   ├── engine.js        QuantCore 赔率/EV/Kelly
│   │   └── forecast.js      AstraDual 双轨
│   ├── services/            业务服务
│   │   ├── broadcast.js     预测变化检测→推送→记账/结算/日报
│   │   ├── collect.js       采集调度
│   │   ├── telegram.js      Bot 通道 + 机主指令鉴权
│   │   ├── ledger.js        播报账本/命中/模拟盈亏
│   │   └── alert.js         漏推自检（8 分钟告警）
│   └── api/router.js        只读 API
├── public/index.html        新 UI（SPA 五视图）
└── test/                    算法 + 服务单测
```

## 数据流

```
yu28 / pc28.help ─ collector 仲裁 ─ Postgres draws（唯一真相源）
官方 predictionNext ─ broadcast（10s 轮询）─ Telegram 推送（机主鉴权指令）
                              └─ ledger 记账/结算 ─ KV+Postgres ─ 日报
draws ─ registry.predictAll ─ /api/algorithms ─ UI 算法矩阵
```

## 原则

1. 单一真相源、单一推送者；2. 算法统一接口可回测可投票；
3. 诚实基准杀组 76.9%/双组 53.8%，命中率带样本量，模拟盈亏注明口径；
4. 免费额度运行（Altare Free + GitHub Pages）；5. 密钥只进环境变量。
