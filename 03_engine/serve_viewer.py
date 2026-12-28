# -*- coding: utf-8 -*-
"""
本地高稳定性静态 Web 服务（禁用缓存，保证 Agent 调完模型刷新即见最新效果）
监听 127.0.0.1:5178，托管 04_viewer/dist
"""

import http.server
import socketserver
import sys
from pathlib import Path

from local_viewer_data import resolve_local_data_request

HOST = "127.0.0.1"
PORT = 5178
DIST_DIR = Path(__file__).resolve().parent.parent / "04_viewer" / "dist"


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def translate_path(self, path):
        return resolve_local_data_request(super().translate_path(path), DIST_DIR)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # 静默常规请求日志，避免后台管道写满阻塞
        pass


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    if not DIST_DIR.exists():
        print(f"[ERROR] 找不到构建目录: {DIST_DIR}", file=sys.stderr)
        sys.exit(1)
    with ReusableTCPServer((HOST, PORT), NoCacheHandler) as httpd:
        print(f"[OK] 全身 3D 数字孪生服务已运行: http://{HOST}:{PORT}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
