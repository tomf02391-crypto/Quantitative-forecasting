#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PC28 数据服务（统一真相源）
============================
把 datahub（权威数据）与 analyze（统计分析）暴露为 HTTP 服务，
让前端不再自己抓数据、自己算统计。

端点
----
  GET /api/draws?limit=N        开奖数据（升序）
  GET /api/audit               完整性审计结果
  GET /api/analysis            统计分析结果（含缓存）
  GET /api/health              健康检查
  GET /api/meta                服务元信息

设计要点
--------
- 只读服务：写入由 datahub watch 负责，避免并发写冲突
- 概率表单一来源：由枚举计算，不在多处硬编码
- 分析结果带缓存：样本未变时不重复计算
- CORS 全开：允许本地前端直接调用

用法
----
    python server.py            # 默认 127.0.0.1:8790
    python server.py --port 9000 --host 0.0.0.0
"""
import argparse
import datetime
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE_DIR)

import datahub  # noqa: E402  复用其 L3 审计
import analyze as analyzer  # noqa: E402  复用其统计

VERSION = '1.0.0'
START_TIME = datetime.datetime.now()

# 分析结果缓存：样本指纹不变则不重算
_cache = {'fingerprint': None, 'analysis': None, 'computed_at': None}
_cache_lock = threading.Lock()


def db_fingerprint(db):
    """用记录数与最新期号构成指纹，足够判断样本是否变化"""
    if not db:
        return 'empty'
    keys = sorted(db.keys(), key=int)
    return f'{len(keys)}:{keys[-1]}'


def get_db():
    return datahub.load_db()


def get_analysis():
    """返回分析结果，命中缓存则直接返回"""
    db = get_db()
    fp = db_fingerprint(db)
    with _cache_lock:
        if _cache['fingerprint'] == fp and _cache['analysis'] is not None:
            return _cache['analysis'], _cache['computed_at'], True

    if len(db) < 30:
        return {'error': 'insufficient_data', 'count': len(db)}, None, False

    # convert db dict -> recs list for analyzer
    recs = []
    for k in sorted(db.keys(), key=int):
        v = db[k]
        recs.append({'nbr': v['nbr'], 'nums': v['nums'],
                     'sum': v['sum'], 'time': v.get('time', '')})

    try:
        an = analyzer.analyze(recs)
    except Exception as e:  # noqa: BLE001
        return {'error': f'analysis_failed: {e}'}, None, False

    ts = datetime.datetime.now().isoformat(timespec='seconds')
    with _cache_lock:
        _cache['fingerprint'] = fp
        _cache['analysis'] = an
        _cache['computed_at'] = ts
    return an, ts, False


class Handler(BaseHTTPRequestHandler):
    server_version = f'PC28DataHub/{VERSION}'

    def log_message(self, fmt, *args):
        # 只记错误，避免刷屏
        if args and str(args[1]).startswith(('4', '5')):
            sys.stderr.write(f'[server] {fmt % args}\n')

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Max-Age', '600')

    def _send(self, payload, status=200, cache='no-store'):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.end_headers()
        self.wfile.write(body)

    def _err(self, code, msg, status=400):
        self._send({'error': {'code': code, 'message': msg}}, status)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        # 防御：畸形请求可能导致 self.path 不完整
        try:
            u = urlparse(self.path)
            path = u.path.rstrip('/') or '/'
            qs = parse_qs(u.query)
        except Exception:
            return self._err('BAD_REQUEST', '请求路径无法解析', 400)

        try:
            if path in ('/', '/api/health'):
                self._health()
            elif path == '/api/meta':
                self._meta()
            elif path == '/api/draws':
                self._draws(qs)
            elif path == '/api/audit':
                self._audit()
            elif path == '/api/analysis':
                self._analysis()
            else:
                self._err('NOT_FOUND', f'未知路径 {path}', 404)
        except (BrokenPipeError, ConnectionResetError):
            # 客户端中途断开：无从回复，静默
            pass
        except Exception as e:  # noqa: BLE001
            try:
                self._err('INTERNAL', f'{type(e).__name__}: {e}', 500)
            except Exception:
                pass

    def _health(self):
        db = get_db()
        keys = sorted(db.keys(), key=int) if db else []
        self._send({
            'ok': True,
            'version': VERSION,
            'uptime_sec': int((datetime.datetime.now() - START_TIME).total_seconds()),
            'count': len(db),
            'range': {'first': keys[0], 'last': keys[-1]} if keys else None,
        })

    def _meta(self):
        self._send({
            'version': VERSION,
            'endpoints': {
                '/api/draws': 'GET ?limit=N&since=NBR — 开奖数据（升序）',
                '/api/audit': 'GET — 完整性审计',
                '/api/analysis': 'GET — 统计分析（带缓存）',
                '/api/health': 'GET — 健康检查',
                '/api/meta': 'GET — 本说明',
            },
            'probability_table': {
                'note': '由 1000 种有序组合枚举得出，唯一真相源',
                'combo': analyzer.COMBO_P,
                'sum_dist': analyzer.DIST,
            },
        })

    def _draws(self, qs):
        db = get_db()
        if not db:
            return self._send({'count': 0, 'draws': []})
        keys = sorted(db.keys(), key=int)

        since = qs.get('since', [None])[0]
        if since:
            try:
                since_i = int(since)
                keys = [k for k in keys if int(k) > since_i]
            except ValueError:
                return self._err('BAD_PARAM', 'since 必须是整数期号')

        limit = qs.get('limit', ['0'])[0]
        try:
            limit = int(limit)
        except ValueError:
            return self._err('BAD_PARAM', 'limit 必须是整数')
        if limit > 0:
            keys = keys[-limit:]

        draws = [{
            'nbr': db[k]['nbr'],
            'nums': db[k]['nums'],
            'sum': db[k]['sum'],
            'combo': db[k]['combo'],
            'time': db[k].get('time', ''),
        } for k in keys]

        self._send({'count': len(draws), 'draws': draws})

    def _audit(self):
        self._send(datahub.audit())

    def _analysis(self):
        an, ts, cached = get_analysis()
        payload = dict(an) if isinstance(an, dict) else {'error': 'bad'}
        payload['_meta'] = {
            'computed_at': ts,
            'cached': cached,
            'fingerprint': db_fingerprint(get_db()),
        }
        self._send(payload)


def main():
    ap = argparse.ArgumentParser(description='PC28 数据服务')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8790)
    args = ap.parse_args()

    class Server(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

        def handle_error(self, request, client_address):
            """客户端断开属正常现象，静默；其他异常打印但不断服务。"""
            import sys as _sys
            exc = _sys.exc_info()[1]
            if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
                return
            _sys.stderr.write(
                f'[server] 处理 {client_address} 出错: {type(exc).__name__}: {exc}\n')

    srv = Server((args.host, args.port), Handler)
    db = get_db()
    print(f'PC28 数据服务 v{VERSION}')
    print(f'  地址: http://{args.host}:{args.port}')
    print(f'  数据: {len(db)} 期')
    print(f'  端点: /api/draws /api/audit /api/analysis /api/health /api/meta')
    print('  Ctrl+C 停止')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止')


if __name__ == '__main__':
    main()
