# -*- coding: utf-8 -*-
"""
全身肌肉骨骼数字孪生 · 独立 Windows 本地桌面软件 (Native Desktop App)
"""

import ctypes
from ctypes import wintypes
import http.server
import os
import socketserver
import sys
import threading
from pathlib import Path

import webview

def resolve_dist_dir() -> Path:
    base = Path(sys.executable) if getattr(sys, "frozen", False) else Path(__file__)
    return base.resolve().parents[1] / "04_viewer" / "dist"


DIST_DIR = resolve_dist_dir()


class QuietNoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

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
    httpd = ThreadedLocalServer(("localhost", 0), QuietNoCacheHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def resolve_icon_path() -> Path:
    name = "app_icon_ceramic_v10.ico"
    for base in (Path(getattr(sys, "_MEIPASS", Path(__file__).parent)),
                 Path(sys.executable).parent, DIST_DIR.parents[1] / "03_engine"):
        if (base / name).is_file():
            return base / name
    raise FileNotFoundError(name)


def bind_window_icons(window, icon_path):
    # 仅操作当前 WebView 所属的 WinForms 窗口。图标由进程持有至窗口关闭。
    hwnd = window.native.Handle.ToInt64()
    user = ctypes.WinDLL("user32", use_last_error=True)
    load = user.LoadImageW
    load.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
                     ctypes.c_int, ctypes.c_int, wintypes.UINT]
    load.restype = wintypes.HICON
    send = user.SendMessageW
    send.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    send.restype = ctypes.c_ssize_t
    user.GetDpiForWindow.argtypes = [wintypes.HWND]
    dpi = user.GetDpiForWindow(hwnd) or 96
    for kind, size in ((1, max(48, round(32*dpi/96))), (0, round(16*dpi/96))):
        icon = load(None, str(icon_path), 1, size, size, 0x10)  # IMAGE_ICON, LR_LOADFROMFILE
        if icon:
            send(hwnd, 0x0080, kind, icon)  # WM_SETICON


def main():
    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
        "WholeBodyMusculoskeletalTwin.Desktop.V10")
    icon_path = resolve_icon_path()
    if not DIST_DIR.exists() or not (DIST_DIR / "index.html").exists():
        ctypes.windll.user32.MessageBoxW(
            0,
            "未找到 04_viewer/dist，请先构建桌面前端。",
            "全身肌肉骨骼数字孪生 - 启动提示",
            0x10,
        )
        sys.exit(1)

    httpd, port = start_embedded_server()
    url = f"http://localhost:{port}/"

    window = webview.create_window(
        title="全身肌肉骨骼数字孪生工作站 · 男女双模型",
        url=url,
        width=1540,
        height=920,
        min_size=(1120, 680),
        background_color="#F5F5F7",
        resizable=True,
    )

    try:
        # 使用 Windows 原生 EdgeChromium (WebView2) 硬件加速渲染
        window.events.shown += lambda: bind_window_icons(window, icon_path)
        webview.start(gui="edgechromium", debug=False, icon=str(icon_path))
    finally:
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
