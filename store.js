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
