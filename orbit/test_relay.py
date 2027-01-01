#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v7.2 中继回归测试（不连真上游，全部打本地 mock）
================================================
覆盖：
  1) 正常代理：路径白名单、X-Api-Key 注入、CORS 回显
  2) ALLOWED_ORIGINS 白名单：命中放行、未命中 403
  3) RELAY_TOKEN：缺失 401、正确放行
  4) 限流：超过 RATE_LIMIT_PER_MIN 返回 429
  5) nbr 透传与上限裁剪
  6) 非白名单路径 404

用法：python test_relay.py <orbit-relay.py 所在目录>
"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
RELAY = os.path.join(HERE, "orbit-relay.py")
MOCK_PORT = 18787
RELAY_PORT = 18788
_results = []


def check(name, ok, detail=""):
    _results.append((name, ok, detail))
    print(("  PASS  " if ok else "  FAIL  ") + name + ((" — " + detail) if detail and not ok else ""))


class MockUpstream(BaseHTTPRequestHandler):
    """替身上游：记录收到的 X-Api-Key 和查询串，回固定 JSON"""

    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/api/kj.json"):
            body = json.dumps({"data": {"nbr": "1234567", "number": "1+2+3=6", "num": 6},
                               "echo_query": self.path,
                               "echo_key": self.headers.get("X-Api-Key", "")}).encode()
            self.send_response(200)
        else:
            body = json.dumps({"data": {"0": 3, "1": 17}}).encode()
            self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def start_relay(env_extra, port):
    env = dict(os.environ)
    env.update(env_extra)
    env["YU28_BASE"] = f"http://127.0.0.1:{MOCK_PORT}"
    env["YU28_API_KEY"] = "yu28_test_key_abcdef"
    env["PORT"] = str(port)
    p = subprocess.Popen([sys.executable, RELAY], env=env,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    for _ in range(60):
        try:
            # 探测打 404 路径：它在代理白名单外，不经过限流计数，
            # 否则「限流」用例会被这次探测白吃一个额度。
            urllib.request.urlopen(f"http://127.0.0.1:{port}/__probe", timeout=0.4)
            return p
        except urllib.error.HTTPError:
            return p  # 有响应即可，状态码后面单独断言
        except Exception:
            time.sleep(0.1)
    out, err = p.communicate(timeout=3) if p.poll() is not None else (b"", b"")
    raise RuntimeError("relay failed to start: " + err.decode(errors="replace"))


def get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(), dict(e.headers)


def stop(p):
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()


def main():
    mock = ThreadingHTTPServer(("127.0.0.1", MOCK_PORT), MockUpstream)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    print("mock upstream on :%d" % MOCK_PORT)

    # ---------- 场景 A：无白名单、无 token、宽松限流 ----------
    print("\n[A] 默认配置（无白名单）")
    p = start_relay({"RATE_LIMIT_PER_MIN": "1000"}, RELAY_PORT)
    try:
        st, body, hdr = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json")
        check("A1 正常代理返回 200", st == 200, f"got {st}")
        j = json.loads(body) if st == 200 else {}
        check("A2 X-Api-Key 已注入", j.get("echo_key") == "yu28_test_key_abcdef", str(j.get("echo_key")))
        check("A3 CORS 回显通配", hdr.get("Access-Control-Allow-Origin") == "*", str(hdr.get("Access-Control-Allow-Origin")))
        check("A4 默认不转发 t= 缓存指纹", "t=" not in j.get("echo_query", ""), j.get("echo_query", ""))

        st, body, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json?nbr=3")
        j = json.loads(body) if st == 200 else {}
        check("A5 nbr 正常透传", "nbr=3" in j.get("echo_query", ""), j.get("echo_query", ""))

        st, body, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json?nbr=99999")
        j = json.loads(body) if st == 200 else {}
        check("A6 超限 nbr 被丢弃", "nbr=" not in j.get("echo_query", ""), j.get("echo_query", ""))

        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/nope")
        check("A7 非白名单路径 404", st == 404, f"got {st}")
    finally:
        stop(p)

    # ---------- 场景 B：ALLOWED_ORIGINS ----------
    print("\n[B] 来源白名单")
    p = start_relay({"ALLOWED_ORIGINS": "https://orbit.example.com,https://b.example.com",
                     "RATE_LIMIT_PER_MIN": "1000"}, RELAY_PORT)
    try:
        st, _, hdr = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json",
                         {"Origin": "https://orbit.example.com"})
        check("B1 白名单来源放行", st == 200, f"got {st}")
        check("B2 回显具体来源", hdr.get("Access-Control-Allow-Origin") == "https://orbit.example.com",
              str(hdr.get("Access-Control-Allow-Origin")))
        check("B3 带 Vary: Origin", "Origin" in (hdr.get("Vary") or ""), str(hdr.get("Vary")))

        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json",
                       {"Origin": "https://evil.example.net"})
        check("B4 非白名单来源 403", st == 403, f"got {st}")

        st, _, hdr = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json")
        check("B5 无 Origin 的本机调用放行", st == 200, f"got {st}")
        check("B6 无 Origin 时回显通配", hdr.get("Access-Control-Allow-Origin") == "*",
              str(hdr.get("Access-Control-Allow-Origin")))
    finally:
        stop(p)

    # ---------- 场景 C：RELAY_TOKEN ----------
    print("\n[C] 访问 token")
    p = start_relay({"RELAY_TOKEN": "s3cret", "RATE_LIMIT_PER_MIN": "1000"}, RELAY_PORT)
    try:
        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json")
        check("C1 缺 token 返回 401", st == 401, f"got {st}")
        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json", {"X-Relay-Token": "s3cret"})
        check("C2 头部 token 放行", st == 200, f"got {st}")
        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json?token=s3cret")
        check("C3 查询参数 token 放行", st == 200, f"got {st}")
        st, _, _ = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json", {"X-Relay-Token": "wrong"})
        check("C4 错误 token 拒绝", st == 401, f"got {st}")
    finally:
        stop(p)

    # ---------- 场景 D：限流 ----------
    print("\n[D] 限流（上限 3/分钟）")
    p = start_relay({"RATE_LIMIT_PER_MIN": "3"}, RELAY_PORT)
    try:
        codes = [get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json")[0] for _ in range(5)]
        check("D1 前 3 次放行", codes[:3] == [200, 200, 200], str(codes))
        check("D2 第 4 次起 429", codes[3] == 429 and codes[4] == 429, str(codes))
        st, _, hdr = get(f"http://127.0.0.1:{RELAY_PORT}/api/kj.json")
        check("D3 429 带 Retry-After", (hdr.get("Retry-After") or "") != "", str(hdr.get("Retry-After")))
    finally:
        stop(p)

    mock.shutdown()

    passed = sum(1 for _, ok, _ in _results if ok)
    total = len(_results)
    print("\n%s  %d/%d 通过" % ("ALL PASS" if passed == total else "FAILURES", passed, total))
    if passed != total:
        for name, ok, detail in _results:
            if not ok:
                print("   - " + name + ("  " + detail if detail else ""))
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
