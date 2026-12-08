"""Serve the local UI without exposing it on the LAN. SPDX-License-Identifier: MIT."""
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
import argparse
import os
import subprocess
from threading import Timer
ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
 extensions_map={**SimpleHTTPRequestHandler.extensions_map,'.mjs':'text/javascript'}
 def __init__(self,*a,**kw):super().__init__(*a,directory=str(ROOT),**kw)
 def end_headers(self):
  self.send_header('Cache-Control','no-store')
  self.send_header('X-Content-Type-Options','nosniff')
  self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'")
  super().end_headers()

def browser():
    for var in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'):
        base = os.environ.get(var)
        if not base:
            continue
        for app in ('Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'):
            candidate = Path(base) / app
            if candidate.is_file():
                return candidate


def launch(page):
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        url = f'http://127.0.0.1:{server.server_port}/web/{page}'
        print(f'请用 Edge 或 Chrome 打开 {url}\n使用期间请保持本窗口打开。', flush=True)
        executable = browser()
        if executable:
            Timer(.15, subprocess.Popen, args=([str(executable), url],)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--port',type=int,default=8765);a=p.parse_args();print(f'Open http://127.0.0.1:{a.port}/web/cat.html (Ctrl+C to stop)',flush=True)
 ThreadingHTTPServer(('127.0.0.1',a.port),Handler).serve_forever()
