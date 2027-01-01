// 职责：Postgres 数据层（draws/账本/审计/查询），无库时静默降级。
// store.js — Postgres 数据层（可选，DATABASE_URL 存在时启用）
// 表：draws（双源仲裁后的开奖）、ledger_entries（播报账本 JSONB）
// 无 DATABASE_URL 或 pg 未安装时所有函数静默降级为 no-op，推送链路不受影响。
let pool = null, initDone = false;

async function getPool() {
  if (initDone) return pool;
  initDone = true;
  if (!process.env.DATABASE_URL) return null;
  try {
    const { default: pg } = await import("pg");
    // Altare Postgres 用自签证书；连接串里的 sslmode 会覆盖下面的 ssl 配置，必须剥掉
    const cs = process.env.DATABASE_URL.replace(/([?&])sslmode=[^&]*/g, "$1").replace(/[?&]$/, "");
    pool = new pg.Pool({
      connectionString: cs,
      ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
      max: 2, idleTimeoutMillis: 30000, connectionTimeoutMillis: 8000,
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS draws (
        nbr BIGINT PRIMARY KEY, nums INT[] NOT NULL, sum INT NOT NULL,
        combo TEXT NOT NULL, draw_time TEXT, source TEXT, status TEXT,
        updated_at TIMESTAMPTZ DEFAULT now());
      CREATE TABLE IF NOT EXISTS ledger_entries (
        nbr BIGINT PRIMARY KEY, entry JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT now());`);
    console.log("[store] postgres connected, schema ready");
  } catch (e) {
    console.warn("[store] postgres unavailable, degrading:", e.message);
    pool = null;
  }
  return pool;
}

export async function upsertDraws(draws) {
  const p = await getPool(); if (!p || !draws?.length) return 0;
  let n = 0;
  for (const d of draws) {
    await p.query(
      `INSERT INTO draws (nbr,nums,sum,combo,draw_time,source,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (nbr) DO UPDATE SET nums=$2,sum=$3,combo=$4,draw_time=$5,source=$6,status=$7,updated_at=now()`,
      [d.nbr, d.nums, d.sum, d.combo, d.time || null, (d.sources || [d.source]).join("+"), d.status || "single"]);
    n++;
  }
  return n;
}

export async function syncLedger(entries) {
  const p = await getPool(); if (!p || !entries?.length) return 0;
  let n = 0;
  for (const e of entries.slice(-50)) {
    await p.query(
      `INSERT INTO ledger_entries (nbr,entry) VALUES ($1,$2)
       ON CONFLICT (nbr) DO UPDATE SET entry=$2,updated_at=now()`,
      [e.nbr, JSON.stringify(e)]);
    n++;
  }
  return n;
}

export async function dbStats() {
  const p = await getPool(); if (!p) return null;
  const r = await p.query(
    `SELECT (SELECT count(*) FROM draws) AS draws,
            (SELECT max(nbr) FROM draws) AS latest_draw,
            (SELECT count(*) FROM ledger_entries) AS ledger`);
  return r.rows[0];
}

// ---- Orbit v8 数据服务接口（合并自 xingshu-mail server.py 语义，Node/Postgres 实现）----
export function probabilityTable() {
  const sums = {}, combos = { "小单": 0, "小双": 0, "大单": 0, "大双": 0 };
  for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) {
    const s = a + b + c;
    sums[s] = (sums[s] || 0) + 1;
    combos[(s >= 14 ? "大" : "小") + (s % 2 ? "单" : "双")]++;
  }
  const pct = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v / 1000]));
  return { sums: pct(sums), combos: pct(combos) };
}

export function auditDraws(draws) {
  const sorted = [...draws].sort((x, y) => Number(x.nbr) - Number(y.nbr));
  const missing = [];
  for (let i = 1; i < sorted.length; i++) {
    for (let n = Number(sorted[i - 1].nbr) + 1; n < Number(sorted[i].nbr); n++) missing.push(n);
  }
  let sumErrors = 0, comboErrors = 0;
  const sumCounts = {};
  for (const d of sorted) {
    const s = d.nums.reduce((a, b) => a + b, 0);
    if (s !== d.sum) sumErrors++;
    const combo = (s >= 14 ? "大" : "小") + (s % 2 ? "单" : "双");
    if (combo !== d.combo) comboErrors++;
    sumCounts[s] = (sumCounts[s] || 0) + 1;
  }
  const table = probabilityTable().sums;
  let chi2 = 0;
  if (sorted.length) {
    for (let s = 0; s <= 27; s++) {
      const exp = table[s] * sorted.length;
      const obs = sumCounts[s] || 0;
      if (exp > 0) chi2 += (obs - exp) ** 2 / exp;
    }
  }
  return {
    count: sorted.length,
    first: sorted[0]?.nbr ?? null, last: sorted[sorted.length - 1]?.nbr ?? null,
    missingCount: missing.length, missing: missing.slice(0, 100),
    sumErrors, comboErrors,
    chi2: Math.round(chi2 * 100) / 100, chi2CriticalDf27: 40.1,
    distributionOk: sorted.length < 100 ? null : chi2 < 40.1,
  };
}

export async function getDraws(limit = 0, since = null) {
  const p = await getPool(); if (!p) return [];
  const params = [];
  let sql = "SELECT nbr,nums,sum,combo,draw_time AS time,status,source FROM draws";
  if (since) { params.push(since); sql += ` WHERE nbr > $${params.length}`; }
  sql += " ORDER BY nbr DESC";
  if (limit > 0) { params.push(Math.min(limit, 5000)); sql += ` LIMIT $${params.length}`; }
  else sql += " LIMIT 5000";
  const r = await p.query(sql, params);
  return r.rows.reverse().map(d => ({ ...d, nbr: String(d.nbr) }));
}
