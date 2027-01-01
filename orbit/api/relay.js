/**
 * 星枢 Orbit · yu28 同源中继（Vercel Edge Function）· v7.2
 *
 * 作用：浏览器 → 本函数（同源，无 CORS 问题） → yu28.top（服务端注入 X-Api-Key）
 *
 * 路由：
 *   GET /api/kj.json        开奖数据
 *   GET /api/yl.json        遗漏数据
 *   支持透传 ?nbr=3
 *
 * 必需的 Vercel 环境变量：
 *   YU28_API_KEY = yu28_xxxxxxxxxxxx
 *
 * 可选环境变量（v7.2 新增，强烈建议配置）：
 *   ALLOWED_ORIGINS = https://orbit.example.com,https://orbit-git-main.vercel.app
 *     - 逗号分隔的来源白名单。配置后只给白名单来源回显 CORS，其余来源直接 403，
 *       防止任何人白嫖你的 Key 额度。
 *     - 留空 = 当前行为（Access-Control-Allow-Origin: *），仅适合纯本地调试。
 *   RELAY_TOKEN = 一段随机串
 *     - 配置后要求请求带 ?token= 或 X-Relay-Token 头，给私有部署再多一层门。
 *   RATE_LIMIT_PER_MIN = 120
 *     - 单 IP 每分钟请求上限，默认 120。基于实例内存，重启后清零。
 *   UPSTREAM_NBR_MAX = 100
 *     - ?nbr= 允许的最大值，默认 100，避免一次拉走整个历史库。
 *
 * v7.2 修复记录：
 *   1) CORS 由通配改为可配置白名单，并加来源校验（防止 Key 被第三方页面白嫖）。
 *   2) 上游错误响应不再被当成正常 JSON 缓存，避免一次 5xx 被钉住 2 秒。
 *   3) 缓存键加入 nbr，之前所有 nbr 共用一份缓存。
 *   4) 增加按 IP 的每分钟限流与可选 token。
 */

export const config = { runtime: 'edge' };

const UPSTREAM = {
  kj: 'https://yu28.top/api/kj.json',
  yl: 'https://yu28.top/api/yl.json'
};

// 极短内存缓存：挡住同一实例上的并发/重复请求，降低打上游的频率
const CACHE_TTL = 2000;
const cache = new Map();
const rateBuckets = new Map();

function env(name, fallback = '') {
  const v = typeof process !== 'undefined' && process.env ? process.env[name] : '';
  return (v == null ? fallback : String(v)).trim() || fallback;
}

function corsHeaders(origin) {
  const allow = origin
    ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' }
    : { 'Access-Control-Allow-Origin': '*' };
  return {
    ...allow,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Api-Key, X-Relay-Token',
    'Access-Control-Max-Age': '600'
  };
}

function json(body, status = 200, extra = {}, origin = '') {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(origin),
      'Cache-Control': 'public, max-age=0, s-maxage=2, stale-while-revalidate=10',
      ...extra
    }
  });
}

function fail(code, message, status, origin = '') {
  return json(JSON.stringify({ error: { code, message } }), status, {}, origin);
}

/**
 * 来源校验：ALLOWED_ORIGINS 为空时放行任意来源（旧的本地调试行为），
 * 配置后只放行白名单，并对不在名单内的来源回 403。
 */
function checkOrigin(request) {
  const allowList = env('ALLOWED_ORIGINS')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const origin = (request.headers.get('origin') || '').replace(/\/+$/, '');
  if (!allowList.length) return { ok: true, origin: '' };
  // 同源部署、curl、服务端调用可能不带 Origin：此时用 Referer 兜底，两者都没有才拒绝
  const referer = request.headers.get('referer') || '';
  const candidate = origin || (referer ? new URL(referer).origin : '');
  if (!candidate) return { ok: false, origin: '' };
  if (allowList.includes(candidate)) return { ok: true, origin: candidate };
  return { ok: false, origin: candidate };
}

function checkToken(request, url) {
  const expected = env('RELAY_TOKEN');
  if (!expected) return true;
  const given = request.headers.get('x-relay-token') || url.searchParams.get('token') || '';
  return given === expected;
}

/** 极简滑动窗口限流：单实例内存计数，够挡住脚本刷量，不做跨实例精确配额 */
function allowByRate(ip) {
  const limit = Number(env('RATE_LIMIT_PER_MIN', '120')) || 120;
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > 60000) {
    rateBuckets.set(ip, { start: now, count: 1 });
    if (rateBuckets.size > 5000) rateBuckets.clear();
    return true;
  }
  bucket.count++;
  return bucket.count <= limit;
}

export default async function handler(req) {
  const url = new URL(req.url);

  // 兼容 /api/kj.json、/api/yl.json（catch-all 路由），以及 /api/relay?kind=kj
  const last = (url.pathname.split('/').pop() || '').toLowerCase();
  let kind = '';
  if (/^kj(\.json)?$/.test(last)) kind = 'kj';
  else if (/^yl(\.json)?$/.test(last)) kind = 'yl';
  else if (last === 'relay' || last === '') kind = url.searchParams.get('kind') === 'yl' ? 'yl' : 'kj';
  if (!kind) return fail('NOT_FOUND', '支持的路径：/api/kj.json、/api/yl.json', 404);

  if (req.method === 'OPTIONS') {
    const o = checkOrigin(req);
    return new Response(null, { status: 204, headers: corsHeaders(o.origin) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return fail('METHOD_NOT_ALLOWED', '仅支持 GET', 405);
  }

  const o = checkOrigin(req);
  if (!o.ok) {
    return fail('ORIGIN_DENIED', '当前来源未被允许：请把站点来源加入 Vercel 环境变量 ALLOWED_ORIGINS', 403, o.origin);
  }
  if (!checkToken(req, url)) {
    return fail('TOKEN_REQUIRED', '缺少或错误的 RELAY_TOKEN', 401, o.origin);
  }

  const key = env('YU28_API_KEY');
  if (!key) {
    return fail(
      'MISSING_KEY',
      '服务端未配置 YU28_API_KEY 环境变量，请在 Vercel 项目 Settings → Environment Variables 中添加后重新部署',
      500,
      o.origin
    );
  }

  // 只透传白名单参数，避免把本中继变成任意 URL 的开放代理
  const nbr = (url.searchParams.get('nbr') || '').trim();
  const nbrMax = Number(env('UPSTREAM_NBR_MAX', '100')) || 100;
  const query = /^\d{1,8}$/.test(nbr) && Number(nbr) <= nbrMax ? `?nbr=${nbr}` : '';

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';
  if (!allowByRate(ip)) {
    return fail('RATE_LIMITED', '请求过于频繁，请稍后再试', 429, o.origin);
  }

  const cacheKey = kind + query;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.t < CACHE_TTL) {
    return json(hit.body, 200, { 'X-Relay-Cache': 'hit' }, o.origin);
  }

  let upstream;
  try {
    upstream = await fetch(UPSTREAM[kind] + query, {
      headers: {
        'X-Api-Key': key,
        'Accept': 'application/json',
        'User-Agent': 'orbit-engine-relay/1.1'
      }
    });
  } catch (e) {
    return fail('UPSTREAM_UNREACHABLE', '无法连接到 yu28.top：' + (e && e.message ? e.message : e), 502, o.origin);
  }

  const body = await upstream.text();
  // v7.2 修复：只缓存 2xx 且非空响应，避免一次上游抖动被缓存放大
  if (upstream.status === 200 && body) {
    if (cache.size > 50) cache.clear();
    cache.set(cacheKey, { t: Date.now(), body });
  }
  // 上游状态码原样回传，前端可据此区分"鉴权失败"与"中继故障"
  return json(body, upstream.status, { 'X-Relay-Cache': 'miss' }, o.origin);
}
