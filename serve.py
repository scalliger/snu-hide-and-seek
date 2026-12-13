# Tiny local web server for trying the game on a laptop.
# Started by play-on-laptop.bat; you can also run: python serve.py
# Picks the first free port from 8417 up, then opens the game in your browser.
import http.server
import os
import socket
import sys
import threading
import webbrowser

os.chdir(os.path.dirname(os.path.abspath(__file__)))
Handler = http.server.SimpleHTTPRequestHandler
# Some Windows setups report .js as text/plain, which browsers refuse to run.
Handler.extensions_map.update({
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
})


def in_use(port):
    # Another program may be listening on IPv4 or IPv6; check both.
    for family, host in ((socket.AF_INET, '127.0.0.1'), (socket.AF_INET6, '::1')):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as s:
                s.settimeout(0.3)
                if s.connect_ex((host, port)) == 0:
                    return True
        except OSError:
            pass
    return False


start = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 8417
httpd = None
for port in range(start, start + 50):
    if in_use(port):
        continue
    try:
        httpd = http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler)
        break
    except OSError:
        continue
if httpd is None:
    print('Could not find a free port. Close some programs and try again.')
    input('Press Enter to close.')
    sys.exit(1)

url = f'http://127.0.0.1:{port}'
print(f'\nSNU Hide & Seek is running at {url}')
print('Keep this window open while you play. Close it to stop.\n')
if '--no-open' not in sys.argv:
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()
try:
    httpd.serve_forever()
except KeyboardInterrupt:
    pass
