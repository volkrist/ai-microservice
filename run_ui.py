"""Запуск UI на http://127.0.0.1:8000 (отдельно от API)."""

import os
import webbrowser
from http.server import HTTPServer, SimpleHTTPRequestHandler

PORT = 8000
WEB_DIR = os.path.join(os.path.dirname(__file__), "app", "web")


def run():
    os.chdir(WEB_DIR)
    server = HTTPServer(("", PORT), SimpleHTTPRequestHandler)
    url = f"http://127.0.0.1:{PORT}"
    print(f"UI: {url}")
    print("API должен быть запущен на http://127.0.0.1:8001")
    webbrowser.open(url)
    server.serve_forever()


if __name__ == "__main__":
    run()
