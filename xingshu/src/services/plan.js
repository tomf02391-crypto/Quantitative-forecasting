// QuantCore 计划服务：用 Postgres 开奖实时计算，替代旧 GitHub 定时构建的静态 plan JSON
import { buildPlan, overview, diagnose } from "../algorithms/engine.js";
import { getDraws } from "../data/store.js";
import { config, paths } from "../core/config.js";
import { retryFetch, readJson } from "../core/http.js";

let cache = null;
export async function currentPlan() {
  const now = Date.now();
  if (cache && now - cache.at < 60000) return cache.plan;
  try {
    const draws = await getDraws(3000);
    if (draws.length >= 300) {
      const db = Object.fromEntries(draws.map(d => [d.nbr, d]));
      const plan = buildPlan(db, "pc28_high");
      cache = { at: now, plan };
      return plan;
    }
  } catch (e) { console.warn("[plan] local compute:", e.message); }
  try {
    const r = await retryFetch(config.planUrl, {}, 1);
    if (r.ok) return r.json();
  } catch {}
  return readJson(paths.planLocal, {});
}

export async function bothPlans() {
  const draws = await getDraws(3000);
  const db = Object.fromEntries(draws.map(d => [d.nbr, d]));
  return { pc28: buildPlan(db, "pc28"), pc28_high: buildPlan(db, "pc28_high"),
           overview: overview(db), diagnose: diagnose(db), draws: draws.length };
}
