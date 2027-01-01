// 职责：AstraDual 星枢双轨预测快报。
// forecast.js — 星枢双轨算法（AstraDual）：生成「星枢预测」格式的杀组/双组预测快报
// 数据来源：pc28.help /api/sha（杀组轨）与 /api/sz（双组轨），无需密钥、支持 CORS。
// 双轨判定：🀄组 = 双组命中   🀄杀 = 仅杀组命中   ❌ = 双轨皆失   待开行无标记
// 格式：期号末两位 + 杀组目标 + 双组两组合 + 命中标记 + 和值

const HELP = "https://pc28.help/api";
export const ALGO_NAME = "星枢双轨算法";
export const ALGO_EN = "AstraDual";
export const REPORT_TITLE = "星枢预测";

export async function helpGet(p) {
  const r = await fetch(`${HELP}/${p}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`pc28.help ${p} HTTP ${r.status}`);
  return r.json();
}

export function mark(shaHit, szHit, num) {
  if (szHit) return `🀄组 ${num}`;
  if (shaHit) return `🀄杀 ${num}`;
  return `❌ ${num}`;
}

export async function fetchForecast(rows = 10) {
  const [shaOpen, szOpen, shaNext, szNext] = await Promise.all([
    helpGet(`sha.json?nbr=${rows + 1}`), helpGet(`sz.json?nbr=${rows + 1}`),
    helpGet("sha.json?nbr=1"), helpGet("sz.json?nbr=1"),
  ]);
  const szBy = {};
  for (const x of (szOpen.data || [])) szBy[String(x.nbr)] = x;
  const lines = [];
  for (const s of (shaOpen.data || []).slice(0, rows)) {
    const nbr = String(s.nbr), z = szBy[nbr];
    if (!z || s.hit === null || s.hit === undefined) continue;
    const short = nbr.slice(-2);
    const kill = String(s.predict || "");
    const pair = String(z.predict || "").replace(/,/g, "");
    const num = s.num ?? z.num ?? "";
    lines.push(`${short}期 杀${kill} ${pair}${mark(s.hit, z.hit, num)}`);
  }
  const nx = (shaNext.data || [])[0], nz = (szNext.data || [])[0];
  let nextLine = "";
  if (nx && nz && String(nx.nbr) === String(nz.nbr)) {
    nextLine = `${String(nx.nbr).slice(-2)}期 杀${String(nx.predict || "")} ${String(nz.predict || "").replace(/,/g, "")}`;
  }
  return { lines, nextLine, nextNbr: nx ? String(nx.nbr) : null,
           kills: lines.filter((l) => l.includes("🀄杀")).length,
           pairs: lines.filter((l) => l.includes("🀄组")).length,
           misses: lines.filter((l) => l.includes("❌")).length,
           at: new Date().toISOString() };
}

export function forecastText(f) {
  return [REPORT_TITLE, `最近${f.lines.length}条记录：`, ...f.lines, f.nextLine].filter(Boolean).join("\n");
}
