"""Install both ZIPs in temporary Firefox. Optionally compare public YouTube playback."""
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

import os
import subprocess
import time
from selenium.common.exceptions import WebDriverException

matrix = os.getenv("OVD_PLAYER_CHECK") == "1" or os.getenv("GITHUB_HEAD_REF") == "qa/player-compat-164"
live = matrix or os.getenv("OVD_YOUTUBE_CHECK") == "1" or (
    os.getenv("GITHUB_ACTIONS") and Path(".git").exists() and
    "[youtube-check]" in subprocess.check_output(["git", "log", "-1", "--format=%s"], text=True))

def youtube(driver, label):
    driver.set_page_load_timeout(25)
    try:
        try:
            driver.get("https://www.youtube.com/watch?v=jNQXAC9IVRw")
        except WebDriverException:
            pass
        last = None
        for i in range(16):
            time.sleep(1)
            state = driver.execute_script("""
              const p=document.querySelector('#movie_player'),v=p?.querySelector('video');
              if(v?.paused && v.readyState>=1){v.muted=true;v.play().catch(()=>{});}
              return {title:document.title, time:v?.currentTime, ready:v?.readyState,
                error:v?.error?.code,ad:p?.classList.contains('ad-showing'),
                host:!!document.querySelector("html > div[style*='2147483647']"),
                message:(document.querySelector('.ytp-error-content-wrap,#error-screen,ytd-enforcement-message-view-model')?.innerText||'').slice(0,160)};
            """)
            now=state.get('time') or 0
            if last is not None and not state.get('ad') and now>last+0.3 and now-last<3:
                print("YT_CHECK",label,"playing",last,state)
                break
            last=None if state.get('ad') else now
        else:
            print("YT_CHECK",label,"unconfirmed",state)
    except WebDriverException as e:
        print("YT_CHECK",label,type(e).__name__)
    finally:
        driver.set_page_load_timeout(120)
        driver.get('about:blank')

out = Path("demo-output").resolve()
subprocess.run(["ffmpeg","-loglevel","error","-y","-i",str(out/"ep1.mp4"),"-t","2","-vf","scale=320:180","-c:v","libvpx-vp9","-threads","2",str(out/"player.webm")],check=True)
(out/"player.html").write_text('<!doctype html><video muted playsinline loop></video>')
if matrix:
    import players
    players.fixtures(out)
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
check_ru=os.getenv("OVD_RUTUBE_CHECK")=="1" or os.getenv("GITHUB_HEAD_REF")=="qa/dash-vod-165"
if check_ru:
    import tempfile
    import rutube
    saved=tempfile.TemporaryDirectory()
    options.set_preference("browser.download.folderList",2)
    options.set_preference("browser.download.dir",saved.name)
    options.set_preference("browser.helperApps.neverAsk.saveToDisk","video/mp4,video/mp2t,video/webm")
options.binary_location = shutil.which("firefox")
with webdriver.Firefox(options=options, service=Service(shutil.which("geckodriver"))) as driver:
    driver.set_window_size(840, 1100)
    version = json.loads(Path("manifest.json").read_text())["version"]
    if check_ru: rutube.run(driver,False,saved.name)
    if matrix: baseline=players.run(driver,server.server_port,"baseline")
    if live: youtube(driver,"baseline")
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
        driver.get(f"http://127.0.0.1:{server.server_port}/player.html")
        wait.until(lambda d: d.find_element(By.CSS_SELECTOR, "html > div[style*='2147483647']"))
        driver.execute_script("""
          const v=document.querySelector('video');
          fetch('player.webm').then(r=>r.blob()).then(blob=>{
            v.src=URL.createObjectURL(blob);v.muted=true;v.play();
          });
        """)
        wait.until(lambda d: d.execute_script("const v=document.querySelector('video');return !v.paused && v.currentTime>0.4 && !v.error"))
        print("Verified local blob playback",package.name)
        if live and "Firefox" not in package.name: youtube(driver,"orion-zip")
        if matrix and "Firefox" not in package.name:
            enabled=players.run(driver,server.server_port,"installed")
            assert all(baseline[n] and enabled[n] for n in ("VideoJS","Plyr","HlsJS","DashJS")), (baseline,enabled)
            assert not [n for n in baseline if baseline[n] and not enabled[n]], (baseline,enabled)
        if check_ru and "Firefox" not in package.name: rutube.run(driver,True,saved.name)
        driver.uninstall_addon(addon)
server.shutdown()
if check_ru: saved.cleanup()
