"""Install both ZIPs in temporary Firefox. Use local synthetic media only."""
import shutil
import json
import threading
from functools import partial
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.firefox.service import Service

out = Path("demo-output").resolve()
links = []
for i, height in enumerate([1080, 1080, 720, 1080], 1):
    name = f"mountain-trails-s01e0{i}-{height}p.mp4"
    shutil.copyfile(out / f"ep{i}.mp4", out / name)
    links.append(f'<video preload="metadata" title="Горные маршруты — Сезон 1 Серия {i}" src="{name}" poster="poster{i}.png"></video>')
(out / "index.html").write_text('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Горные маршруты</title><style>body{background:#242536}video{display:none}</style><body><h1>Горные маршруты</h1>' + ''.join(links), encoding='utf8')
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(out)))
threading.Thread(target=server.serve_forever, daemon=True).start()
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
options.binary_location = shutil.which("firefox")
with webdriver.Firefox(options=options, service=Service(shutil.which("geckodriver"))) as driver:
    driver.set_window_size(840, 1100)
    version = json.loads(Path("manifest.json").read_text())["version"]
    for package in [Path("dist/OrionVideoDownloader.zip"), Path(f"dist/OrionVideoDownloader-Firefox-v{version}.zip")]:
        addon = driver.install_addon(str(package.resolve()), temporary=True)
        assert addon
        if "Firefox" in package.name:
            assert addon == 'orion-video-downloader@apostolelite'
        print('Installed in Firefox', driver.capabilities['browserVersion'], addon)
        driver.get(f"http://127.0.0.1:{server.server_port}/")
        wait = WebDriverWait(driver, 20)
        host = wait.until(lambda d: d.find_element(By.CSS_SELECTOR, "html > div[style*='2147483647']"))
        wait.until(lambda d: host.rect['width'] > 0)
        host.click()
        wait.until(lambda d: d.execute_script(
            "return document.elementFromPoint(innerWidth-210,innerHeight-245)===arguments[0]", host))
        print("Panel opened", host.rect)
        driver.get("about:blank")
        driver.uninstall_addon(addon)
server.shutdown()
