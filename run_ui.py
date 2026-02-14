from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

PORT = 8000

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "app" / "web"

print("UI WEB_DIR =", WEB_DIR)


def run():
    handler = partial(SimpleHTTPRequestHandler, directory=str(WEB_DIR))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    print(f"UI URL: http://127.0.0.1:{PORT}")
    httpd.serve_forever()


if __name__ == "__main__":
    run()
