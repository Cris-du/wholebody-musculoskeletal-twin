# -*- coding: utf-8 -*-
"""
全身肌肉骨骼数字孪生 · 独立 Windows 本地桌面软件 (Native Desktop App)
特性：
- 完全脱离浏览器，不依赖任何外部常驻后台服务，永远不会“无法访问此页面”；
- 启动时在进程内自动绑定系统分配的空闲本地回环端口，零端口冲突；
- 直接以原生 Windows WebView2 硬件加速窗口打开，支持 RTX 3060 GPU 60FPS 渲染全部 669 块肌肉与男女双模型；
- 关闭窗口自动退出并回收资源，不留残留进程；
- 支持 AI (Antigravity / Codex) 调完 my_body.json 后点击界面「🔄 刷新模型」立即热更新。
"""

import http.server
import os
import socketserver
import sys
import threading
from pathlib import Path

from local_viewer_data import resolve_local_data_request

import webview

def resolve_dist_dir() -> Path:
    """向上自动定位 04_viewer/dist，兼容脚本直跑与打包后的独立 exe"""
    start = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    for cand in [start, *start.parents]:
        d = cand / "04_viewer" / "dist"
        if (d / "index.html").exists():
            return d
    return Path(__file__).resolve().parent.parent / "04_viewer" / "dist"


DIST_DIR = resolve_dist_dir()


class QuietNoCacheHandler(http.server.SimpleHTTPRequestHandler):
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
        pass


class ThreadedLocalServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_embedded_server():
    """在当前桌面进程内部绑定随机空闲端口（port=0），永不冲突、随窗口关闭自动退出"""
    httpd = ThreadedLocalServer(("127.0.0.1", 0), QuietNoCacheHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def main():
    if not DIST_DIR.exists() or not (DIST_DIR / "index.html").exists():
        import ctypes
        ctypes.windll.user32.MessageBoxW(
            0,
            f"未找到模型渲染目录：\n{DIST_DIR}\n\n请确认软件位于项目根目录下。",
            "全身肌肉骨骼数字孪生 - 启动提示",
            0x10,
        )
        sys.exit(1)

    httpd, port = start_embedded_server()
    url = f"http://127.0.0.1:{port}/"

    window = webview.create_window(
        title="全身肌肉骨骼数字孪生工作站 · 100% 全肌群男女双模型",
        url=url,
        width=1540,
        height=920,
        min_size=(1120, 680),
        background_color="#0a101a",
        resizable=True,
    )

    try:
        # 使用 Windows 原生 EdgeChromium (WebView2) 硬件加速渲染
        webview.start(gui="edgechromium", debug=False)
    finally:
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
