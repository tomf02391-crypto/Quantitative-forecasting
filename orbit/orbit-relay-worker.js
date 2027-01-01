// ============================================================
// Orbit 星轨引擎 · yu28 CORS 中继（Cloudflare Worker 版）v7.2
// ------------------------------------------------------------
// 用途：与 orbit-relay.py 相同——在服务端注入 X-Api-Key 并放行跨域，
// 解决 yu28 只对自家域名回显 access-control-allow-origin 的问题。
//
// 部署（二选一）：
//   A. Cloudflare Dashboard → Workers → Create Worker → 粘贴本文件 → Deploy
//   B. 命令行：npx wrangler deploy orbit-relay-worker.js
//
// 配置 Key（重要，不要把 Key 硬编码进本文件再公开）：
//   wrangler secret put YU28_API_KEY
//   或 Dashboard → Worker → Settings → Variables → Secret 添加 YU28_API_KEY
//
// 可选变量（v7.2 新增）：
//   ALLOWED_ORIGINS  逗号分隔来源白名单，配置后仅白名单来源可调用
//   RELAY_TOKEN      配置后要求 ?token= 或 X-Relay-Token
//   RATE_LIMIT_PER_MIN  单 IP 每分钟上限，默认 120
//   UPSTREAM_NBR_MAX     ?nbr= 上限，默认 100
//
// 部署后把引擎 HTML 里 CONFIG.DATA.YU28.RELAY 改成你的 Worker 地址，例如：
//   RELAY: 'https://orbit-relay.<你的子域>.workers.dev'
//
// v7.2 修复：CORS 可配置白名单、来源校验、按 IP 限流、可选 token、nbr 上限。
// ============================================================

const ALLOWED = {
  '/api/kj.json': 'https://yu28.top/api/kj.json',
  '/api/kj': 'https://yu28.top/api/kj.json',
  '/api/yl.json': 'https://yu28.top/api/yl.json',
  '/api/yl': 'https://yu28.top/api/yl.json',
};

const buckets = new Map();

function corsHeaders(origin) {
  const allow = origin
    ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
    : { 'Access-Control-Allow-Origin': '*' };
  return {
    ...allow,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, X-Api-Key, X-Relay-Token, Authorization',
    'Access-Control-Max-Age': '600',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const allowList = String(env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    const reqOrigin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
    let echoOrigin = '';
    if (allowList.length) {
      if (!reqOrigin) {
        // 本机 curl / 服务端调用：放行但不回显来源
        echoOrigin = '';
      } else if (allowList.includes(reqOrigin)) {
        echoOrigin = reqOrigin;
      } else {
        return json({ error: { code: 'ORIGIN_DENIED', message: '来源未被允许' } }, 403, '');
      }
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(echoOrigin) });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: { code: 'METHOD', message: '只支持 GET' } }, 405, echoOrigin);
    }

    const target = ALLOWED[url.pathname];
    if (!target) {
      return json(
        { error: { code: 'NOT_FOUND', message: '只代理 /api/kj.json、/api/yl.json（含无扩展名版本）' } },
        404,
        echoOrigin
      );
    }

    const expectedToken = String(env.RELAY_TOKEN || '').trim();
    if (expectedToken) {
      const given = request.headers.get('X-Relay-Token') || url.searchParams.get('token') || '';
      if (given !== expectedToken) {
        return json({ error: { code: 'TOKEN_REQUIRED', message: '缺少或错误的 RELAY_TOKEN' } }, 401, echoOrigin);
      }
    }

    const key = env.YU28_API_KEY;
    if (!key) {
      return json(
        { error: { code: 'NO_KEY', message: 'Worker 未配置 YU28_API_KEY 环境变量（Secret）' } },
        500,
        echoOrigin
      );
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limit = Number(env.RATE_LIMIT_PER_MIN || 120) || 120;
    const now = Date.now();
    const b = buckets.get(ip);
    if (!b || now - b.start > 60000) {
      buckets.set(ip, { start: now, count: 1 });
      if (buckets.size > 5000) buckets.clear();
    } else {
      b.count += 1;
      if (b.count > limit) {
        return json({ error: { code: 'RATE_LIMITED', message: '请求过于频繁' } }, 429, echoOrigin);
      }
    }

    // 只透传 nbr，且不允许超过上限；缓存指纹参数不下发到上游
    const nbrMax = Number(env.UPSTREAM_NBR_MAX || 100) || 100;
    const nbr = (url.searchParams.get('nbr') || '').trim();
    const q = /^\d{1,8}$/.test(nbr) && Number(nbr) <= nbrMax ? `?nbr=${nbr}` : '';
    const upstream = target + q;

    try {
      const resp = await fetch(upstream, {
        headers: {
          'X-Api-Key': key,
          Accept: 'application/json',
          'User-Agent': 'OrbitRelay/7.2',
        },
        cache: 'no-store',
      });
      const body = await resp.text();
      return new Response(body, {
        status: resp.status,
        headers: {
          ...corsHeaders(echoOrigin),
          'Content-Type': resp.headers.get('Content-Type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    } catch (e) {
      return json({ error: { code: 'RELAY_UPSTREAM', message: String(e) } }, 502, echoOrigin);
    }
  },
};

function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json; charset=utf-8' },
  });
}
