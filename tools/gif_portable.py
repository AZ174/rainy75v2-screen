"""Local launcher for the Rainy75 V2 custom GIF upload page."""
import os
import subprocess
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Timer

from serve import Handler


def browser():
    for var in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'):
        base = os.environ.get(var)
        if not base:
            continue
        for app in ('Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'):
            candidate = Path(base) / app
            if candidate.is_file():
                return candidate


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        url = f'http://127.0.0.1:{server.server_port}/web/gif.html'
        print(f'请用 Edge 或 Chrome 打开 {url}\n使用期间请保持本窗口打开。', flush=True)
        executable = browser()
        if executable:
            Timer(.15, subprocess.Popen, args=([str(executable), url],)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
