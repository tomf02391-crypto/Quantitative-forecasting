#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
前端静态托管（带故障隔离）
==========================
原版用 socketserver.TCPServer（单线程），一个连接被重置就会让整个服务退出。
浏览器预连接、页面刷新、DevTools 探测都可能触发 ConnectionResetError。

这里修三处：
1. 换成 ThreadingTCPServer —— 并发处理，单连接异常不影响其他
2. 覆写 handle_error —— 连接类异常静默，不打印整段 traceback
3. 加 SO_REUSEADDR + 优雅退出 —— 重启不报端口占用

用法
----
    python serve_ui.py                    # 默认 127.0.0.1:8791
    python serve_ui.py --port 9000 --dir <path>
"""
import argparse
import os
import socketserver
import sys
import threading
from http.server import SimpleHTTPRequestHandler

DEFAULT_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            '..', 'orbit71-fixed', '星枢Orbit_v8.0')

# 这些异常来自客户端主动断开，属正常现象，不应视为服务故障
BENIGN = (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, directory=None, **kw):
        super().__init__(*a, directory=directory, **kw)

    def log_message(self, fmt, *args):
        # 静默正常请求，只记 4xx/5xx
        try:
            code = str(args[1])
        except (IndexError, TypeError):
            return
        if code.startswith(('4', '5')):
            sys.stderr.write('[ui] %s %s\n' % (self.address_string(), fmt % args))

    def end_headers(self):
        # 允许跨域，方便前端页面直接调 8790 的数据服务
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def copyfile(self, source, outputfile):
        """客户端中途断开时静默结束，不抛异常"""
        try:
            super().copyfile(source, outputfile)
        except BENIGN:
            pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True          # 主线程退出时不等子线程

    def handle_error(self, request, client_address):
        """连接类异常静默；其他异常打印但不断服务"""
        exc = sys.exc_info()[1]
        if isinstance(exc, BENIGN):
            return
        sys.stderr.write(f'[ui] 处理 {client_address} 时出错: {type(exc).__name__}: {exc}\n')


def main():
    ap = argparse.ArgumentParser(description='前端静态托管')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8791)
    ap.add_argument('--dir', default=DEFAULT_ROOT, help='要托管的目录')
    args = ap.parse_args()

    root = os.path.abspath(args.dir)
    if not os.path.isdir(root):
        sys.exit(f'目录不存在: {root}')
    if not os.path.isfile(os.path.join(root, 'index.html')):
        sys.exit(f'目录里没有 index.html: {root}')

    def factory(*a, **kw):
        return Handler(*a, directory=root, **kw)

    srv = Server((args.host, args.port), factory)
    print(f'前端托管: http://{args.host}:{args.port}/')
    print(f'  目录: {root}')
    print(f'  并发: 多线程（单连接异常不影响服务）')
    print('  Ctrl+C 停止')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止')
    finally:
        srv.server_close()


if __name__ == '__main__':
    main()
