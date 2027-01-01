#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Orbit 星轨引擎 · yu28 本地中继 (Local Relay) v7.2
================================================
用途：浏览器直连 yu28.top 会被 CORS 白名单拦截（yu28 只对自家域名回显
access-control-allow-origin），且公共 CORS 代理无法转发 X-Api-Key 鉴权头。
本脚本在本机起一个小服务：把 X-Api-Key 注入到服务端请求里，并给响应加上
CORS 头，让单文件 HTML 稳定拿到新接口数据。

只在本地开发时用。线上请用 Vercel（api/relay.js）或 Worker。

用法：
  export YU28_API_KEY=yu28_xxxxxxxxxxxxxxxx
  python3 orbit-relay.py --html index.html
  # 打开 http://127.0.0.1:8787/

Key 读取顺序（先到先得）：
  1. --key 命令行参数
  2. 环境变量 YU28_API_KEY
  3. 同目录 .env.local / .env 文件中的 YU28_API_KEY=...

其他环境变量：
  YU28_BASE          上游地址，默认 https://yu28.top
  PORT               监听端口，默认 8787
  HOST               监听地址，默认 127.0.0.1（只听本机；局域网访问改 0.0.0.0）
  ALLOWED_ORIGINS    v7.2 新增。逗号分隔的来源白名单。配置后只给这些来源回显
                     CORS，其余不带 Origin 的请求（curl/本机）仍然放行。
                     留空 = 回显 *（旧行为）。
  RELAY_TOKEN        v7.2 新增。配置后要求 ?token= 或 X-Relay-Token，私有部署加门。
  RATE_LIMIT_PER_MIN v7.2 新增。单 IP 每分钟上限，默认 120。
  UPSTREAM_NBR_MAX  v7.2 新增。?nbr= 允许的最大值，默认 100。

v7.2 修复记录：
  1) CORS 通配改为可配置白名单；来源被拒时返回 403 而不是继续代理。
  2) 上游非 200 不再被当成页面内容缓存（本脚本原本就不缓存，此处补齐 Retry-After）。
  3) 增加按 IP 的每分钟限流与可选 token。
  4) 上游连接读取加总超时，避免慢响应长期占住线程。
  5) 补 /api/kj、/api/yl 无扩展名路径的 404 文案与实际白名单一致。

注意：本脚本仅供本机使用。若放到公网，任何人都会借你的 Key 消耗额度。
"""
import argparse
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.environ.get("YU28_BASE", "https://yu28.top").rstrip("/")
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8787"))
KEY = ""
ALLOWED_ORIGINS = []
RELAY_TOKEN = ""
RATE_LIMIT = int(os.environ.get("RATE_LIMIT_PER_MIN", "120") or 120)
NBR_MAX = int(os.environ.get("UPSTREAM_NBR_MAX", "100") or 100)

# 允许转发的路径白名单（防 SSRF：只放行 yu28 的两个 JSON 端点）
ALLOWED = {
    "/api/kj.json": BASE + "/api/kj.json",
    "/api/kj": BASE + "/api/kj.json",
    "/api/yl.json": BASE + "/api/yl.json",
    "/api/yl": BASE + "/api/yl.json",
}

HTML_PATH = None  # 由 --html 指定

_lock = threading.Lock()
_buckets = {}


def load_key(cli_key=None):
    """按优先级读取 Key：命令行 > 环境变量 > .env.local > .env"""
    if cli_key:
        return cli_key.strip()
    env = (os.environ.get("YU28_API_KEY") or "").strip()
    if env:
        return env
    here = os.path.dirname(os.path.abspath(__file__))
    for name in (".env.local", ".env"):
        path = os.path.join(here, name)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                for line in f:
                    m = re.match(r"\s*YU28_API_KEY\s*=\s*(.+?)\s*$", line)
                    if m:
                        return m.group(1).strip().strip("'\"")
        except OSError:
            pass
    return ""


def rate_ok(ip):
    """单进程滑动窗口限流，够挡住脚本刷量"""
    now = time.time()
    with _lock:
        start, count = _buckets.get(ip, (now, 0))
        if now - start > 60:
            start, count = now, 0
        count += 1
        _buckets[ip] = (start, count)
        if len(_buckets) > 5000:
            _buckets.clear()
        return count <= RATE_LIMIT


class RelayHandler(BaseHTTPRequestHandler):
    server_version = "OrbitRelay/7.2"

    def log_message(self, fmt, *args):  # 安静点：只记错误
        sys.stderr.write("[relay] %s - %s\n" % (self.address_string(), fmt % args))

    def _origin(self):
        """返回 (是否放行, 要回显的 Origin)。白名单为空时回显 * 并放行。"""
        if not ALLOWED_ORIGINS:
            return True, ""
        origin = (self.headers.get("Origin") or "").rstrip("/")
        if not origin:
            return True, ""  # 本机 curl / 服务端调用
        if origin in ALLOWED_ORIGINS:
            return True, origin
        return False, origin

    def _cors(self, origin=""):
        self.send_header("Access-Control-Allow-Origin", origin or "*")
        if origin:
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Accept, Content-Type, X-Api-Key, X-Relay-Token, Authorization",
        )
        self.send_header("Access-Control-Max-Age", "600")

    def _token_ok(self):
        if not RELAY_TOKEN:
            return True
        given = self.headers.get("X-Relay-Token") or ""
        if not given:
            qs = self.path.split("?", 1)
            if len(qs) > 1:
                m = re.search(r"(?:^|&)token=([^&]*)", qs[1])
                if m:
                    given = m.group(1)
        return given == RELAY_TOKEN

    def do_OPTIONS(self):  # 预检
        ok, origin = self._origin()
        self.send_response(204 if ok else 403)
        self._cors(origin if ok else "")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ALLOWED:
            ok, origin = self._origin()
            if not ok:
                self._json(403, {"error": {"code": "ORIGIN_DENIED",
                                           "message": "来源未被允许，请把站点来源加入 ALLOWED_ORIGINS"}})
                return
            if not self._token_ok():
                self._json(401, {"error": {"code": "TOKEN_REQUIRED",
                                           "message": "缺少或错误的 RELAY_TOKEN"}})
                return
            ip = self.client_address[0]
            if not rate_ok(ip):
                self.send_response(429)
                self._cors(origin)
                self.send_header("Retry-After", "30")
                body = json.dumps({"error": {"code": "RATE_LIMITED",
                                             "message": "请求过于频繁，请稍后再试"}},
                                  ensure_ascii=False).encode("utf-8")
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self._relay(path, origin)
            return
        if HTML_PATH and path in ("/", "/index.html"):
            self._serve_html()
            return
        self._json(404, {"error": {"code": "NOT_FOUND",
                                   "message": "只代理 /api/kj.json、/api/kj、/api/yl.json、/api/yl"}})

    def _relay(self, path, origin=""):
        qs = self.path.split("?", 1)
        query = ""
        if len(qs) > 1:
            # 只透传 nbr（且不超过上限），其余参数丢弃，避免缓存指纹被上游当真
            for seg in qs[1].split("&"):
                if seg.startswith("nbr="):
                    val = seg[4:]
                    if val.isdigit() and int(val) <= NBR_MAX:
                        query = "?nbr=" + val
                    break
        url = ALLOWED[path] + query
        req = urllib.request.Request(url, headers={
            "X-Api-Key": KEY,
            "Accept": "application/json",
            "User-Agent": "OrbitRelay/7.2",
        })
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                body = resp.read()
                self.send_response(resp.status)
                self._cors(origin)
                self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
        except urllib.error.HTTPError as e:
            body = e.read() if e.fp else b""
            self.send_response(e.code)
            self._cors(origin)
            self.send_header("Content-Type", e.headers.get("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:  # noqa: BLE001
            self._json(502, {"error": {"code": "RELAY_UPSTREAM", "message": str(e)}})

    def _serve_html(self):
        try:
            with open(HTML_PATH, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except OSError as e:
            self._json(500, {"error": {"code": "HTML_READ", "message": str(e)}})

    def _json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    global HTML_PATH, KEY, PORT, ALLOWED_ORIGINS, RELAY_TOKEN
    ap = argparse.ArgumentParser(description="yu28 本地中继（注入 X-Api-Key + 放行 CORS）")
    ap.add_argument("--html", help="同时托管的 HTML 页面路径（可选）")
    ap.add_argument("--key", help="yu28 API Key（也可用 YU28_API_KEY 环境变量或 .env.local）")
    ap.add_argument("--port", type=int, help="监听端口，默认 8787")
    ap.add_argument("--origins", help="逗号分隔的来源白名单（默认取 ALLOWED_ORIGINS）")
    ap.add_argument("--token", help="中继访问 token（默认取 RELAY_TOKEN）")
    args = ap.parse_args()

    if args.port:
        PORT = args.port

    ALLOWED_ORIGINS.clear()
    raw_origins = args.origins if args.origins is not None else os.environ.get("ALLOWED_ORIGINS", "")
    ALLOWED_ORIGINS.extend(
        [o.strip().rstrip("/") for o in raw_origins.split(",") if o.strip()]
    )
    RELAY_TOKEN = (args.token or os.environ.get("RELAY_TOKEN", "")).strip()

    KEY = load_key(args.key)
    if not KEY:
        sys.exit(
            "缺少 API Key。请三选一：\n"
            "  1) export YU28_API_KEY=yu28_xxxxxxxxxxxxxxxx\n"
            "  2) 在脚本同目录建 .env.local，写入 YU28_API_KEY=yu28_xxxxxxxxxxxxxxxx\n"
            "  3) python3 orbit-relay.py --key yu28_xxxxxxxxxxxxxxxx"
        )

    if args.html:
        HTML_PATH = os.path.abspath(args.html)
        if not os.path.isfile(HTML_PATH):
            sys.exit("找不到 HTML: " + HTML_PATH)

    server = ThreadingHTTPServer((HOST, PORT), RelayHandler)
    server.daemon_threads = True
    mode = "API 中继 + 页面托管" if HTML_PATH else "仅 API 中继"
    print(f"Orbit 中继 v7.2 已启动（{mode}）")
    print(f"  接口:  http://127.0.0.1:{PORT}/api/kj.json")
    if HTML_PATH:
        print(f"  页面:  http://127.0.0.1:{PORT}/")
    print(f"  上游:  {BASE}  Key: {KEY[:8]}…{KEY[-4:]}")
    print(f"  来源白名单: {', '.join(ALLOWED_ORIGINS) if ALLOWED_ORIGINS else '（未设置，回显 *）'}")
    print(f"  破坏性保护: 单 IP {RATE_LIMIT}/分钟 · nbr 上限 {NBR_MAX}"
          + (" · 已启用 RELAY_TOKEN" if RELAY_TOKEN else ""))
    print("  按 Ctrl+C 停止")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")


if __name__ == "__main__":
    main()
