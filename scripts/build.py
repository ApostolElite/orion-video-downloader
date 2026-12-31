#!/usr/bin/env python3
"""Build a flat, validated Orion extension ZIP from the repository."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from verify_package import verify_package

ROOT = Path(__file__).resolve().parents[1]
FILES = ("manifest.json", "ranges.js", "content.js", "background.js", "probe.js",
         "popup.html", "popup.js", "engine.js", "mux.js", "spool.html", "spool.js", "fonts/JetBrainsMono-Regular.woff2", "fonts/OFL.txt", "LICENSE") + tuple(f"icons/{n}.png" for n in (16, 32, 48, 64, 96, 128, 256))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firefox", action="store_true", help="Build a separate AMO submission")
    firefox = parser.parse_args().firefox
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}", version):
        raise ValueError(f"Invalid extension version: {version!r}")
    if manifest["manifest_version"] != 2:
        raise ValueError("This package expects manifest version 2")
    for size, path in manifest["icons"].items():
        data = (ROOT / path).read_bytes()
        if data[:8] != bytes.fromhex("89504e470d0a1a0a") or data[16:24] != int(size).to_bytes(4, "big") * 2:
            raise ValueError(f"Incorrect icon dimensions: {path}")
    referenced = [*manifest["browser_action"]["default_icon"].values(), *manifest["icons"].values(), *manifest["background"]["scripts"],
                  manifest["browser_action"]["default_popup"],
                  *manifest.get("web_accessible_resources", [])]
    for script in manifest["content_scripts"]:
        referenced.extend(script.get("js", []))
        referenced.extend(script.get("css", []))
    if not set(referenced).issubset(FILES):
        raise ValueError("Manifest references files missing from package list")
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    payload = {name: (ROOT / name).read_bytes() for name in FILES}
    if firefox:
        if manifest["browser_specific_settings"]["gecko"]["id"] != "orion-video-downloader@apostolelite":
            raise ValueError("Unexpected Firefox extension ID")
        target = dist / f"OrionVideoDownloader-Firefox-v{version}.zip"
    else:
        manifest.pop("browser_specific_settings", None)
        manifest["description"] = "Поиск, предпросмотр и скачивание видео, выбор качества и менеджер пользовательских скриптов для Orion."
        manifest["background"]["scripts"] += ["userscripts/vendor/acorn.js", "userscripts/core.js", "userscripts/updates.js"]
        # Reuse the same manifest entry as the existing Orion downloader.
        # Both modules have identical matches, run_at and all_frames.
        manifest["content_scripts"][0]["js"] += ["userscripts/core.js", "userscripts/run.js"]
        for name in ("core.js", "updates.js", "run.js", "manage.html", "manage.js", "manage.css", "vendor/acorn.js", "vendor/acorn.LICENSE", "shiki.user.js"):
            path = "userscripts/" + name
            payload[path] = (ROOT / path).read_bytes()
        payload["popup.html"] = payload["popup.html"].replace(
            b"</html>", '<a href="userscripts/manage.html" target="_blank" style="display:block;text-align:center;padding:12px;background:#7552e9;color:white;border-radius:12px;text-decoration:none">Пользовательские скрипты</a></html>'.encode())
        payload["manifest.json"] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
        target = dist / "OrionVideoDownloader.zip"
    with ZipFile(target, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name in payload:
            info = ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, payload[name], compresslevel=9)
    with ZipFile(target) as archive:
        if archive.testzip() is not None or archive.namelist() != list(payload):
            raise ValueError("Archive verification failed")
        for name in payload:
            if archive.read(name) != payload[name]:
                raise ValueError(f"Archive content mismatch: {name}")
    verify_package(target, version, orion=not firefox)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".zip.sha256").write_text(f"{digest}  {target.name}\n", encoding="utf-8")
    print(f"Built {target.name}: {target.stat().st_size} bytes, SHA-256 {digest}")


if __name__ == "__main__":
    main()
