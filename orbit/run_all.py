#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
一键启动全部服务
================
当前环境的后台进程会被回收，所以这个脚本自带守护：
任一服务退出就自动重启，保证长期可用。

启动三个进程
------------
1. datahub watch  —— 定时抓取、校验、缺口回补
2. server.py      —— HTTP 数据服务 :8790
3. serve_ui.py    —— 前端托管 :8791

用法
----
    python run_all.py                 # 前台守护（Ctrl+C 停止）
    python run_all.py --once          # 只启动一次，不守护
    python run_all.py --interval 300  # 抓取间隔

打开 http://127.0.0.1:8791/index.html 使用。
"""
import argparse
import os
import subprocess
import sys
import time
import threading

BASE = os.path.dirname(os.path.abspath(__file__))
UI_DIR = os.path.join(BASE, '..', 'orbit71-fixed', '星枢Orbit_v8.0')
PY = sys.executable


class Service:
    def __init__(self, name, args, cwd=BASE, restart_delay=5):
        self.name = name
        self.args = args
        self.cwd = cwd
        self.restart_delay = restart_delay
        self.proc = None
        self.restarts = 0
        self.alive = True

    def start(self):
        env = dict(os.environ)
        env['PYTHONUNBUFFERED'] = '1'
        env['PYTHONIOENCODING'] = 'utf-8'
        self.proc = subprocess.Popen(
            [PY, '-u'] + self.args,
            cwd=self.cwd, env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding='utf-8', errors='replace', bufsize=1)
        print(f'[{self.name}] 启动 PID={self.proc.pid}')

    def pump(self):
        """把子进程输出转发到控制台，并检测退出"""
        if not self.proc:
            return
        try:
            for line in self.proc.stdout:
                line = line.rstrip()
                if line:
                    print(f'[{self.name}] {line}')
        except (ValueError, OSError):
            pass

    def watch(self):
        while self.alive:
            self.start()
            self.pump()
            code = self.proc.wait()
            self.restarts += 1
            if not self.alive:
                break
            print(f'[{self.name}] 退出 code={code}，{self.restart_delay}s 后重启'
                  f'（第 {self.restarts} 次）')
            time.sleep(self.restart_delay)

    def stop(self):
        self.alive = False
        if self.proc and self.proc.poll() is None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=5)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass


def main():
    ap = argparse.ArgumentParser(description='一键启动 PC28 全部服务')
    ap.add_argument('--interval', type=int, default=300, help='抓取间隔秒数')
    ap.add_argument('--once', action='store_true', help='不守护，只启动一次')
    args = ap.parse_args()

    if not os.path.isdir(UI_DIR):
        sys.exit(f'前端目录不存在: {UI_DIR}')

    services = [
        Service('datahub', ['datahub.py', 'watch', '--interval', str(args.interval)]),
        Service('server', ['server.py', '--port', '8790']),
        Service('ui', ['serve_ui.py', '--port', '8791', '--dir', UI_DIR]),
    ]

    print('=' * 56)
    print('PC28 全栈服务')
    print('=' * 56)
    print(f'  数据:   http://127.0.0.1:8790/api/health')
    print(f'  页面:   http://127.0.0.1:8791/index.html')
    print(f'  抓取间隔: {args.interval}s')
    print(f'  守护:   {"关闭" if args.once else "开启（退出自动重启）"}')
    print('=' * 56)

    if args.once:
        for s in services:
            s.start()
        print('\n全部已启动，Ctrl+C 停止')
        try:
            while True:
                time.sleep(2)
                for s in services:
                    if s.proc and s.proc.poll() is not None:
                        print(f'[{s.name}] 已退出 code={s.proc.returncode}')
        except KeyboardInterrupt:
            pass
        finally:
            for s in services:
                s.stop()
        return

    threads = [threading.Thread(target=s.watch, daemon=True, name=s.name) for s in services]
    for t in threads:
        t.start()

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print('\n正在停止…')
        for s in services:
            s.stop()
        print('已停止')


if __name__ == '__main__':
    main()
