#!/usr/bin/env python3
"""Check an actual distribution archive, not the pre-build manifest."""
import argparse
import json
from html.parser import HTMLParser
from pathlib import PurePosixPath
from zipfile import ZipFile

class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.files = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        key = {"script": "src", "link": "href", "img": "src", "a": "href"}.get(tag)
        value = attrs.get(key) if key else None
        if value and not any(x in value for x in (":", "#", "?")):
            self.files.append(value)

def verify_package(path, version=None, orion=True):
    with ZipFile(path) as archive:
        names = archive.namelist()
        files = set(names)
        if "manifest.json" not in files:
            raise ValueError("Missing manifest.json at ZIP root (possibly a nested download archive)")
        if len(files) != len(names) or any(n.startswith("/") or ".." in PurePosixPath(n).parts or "\\" in n or n.lower().endswith(".zip") for n in names):
            raise ValueError("Unsafe, duplicate or nested ZIP entries")
        if archive.testzip() is not None:
            raise ValueError("Bad ZIP CRC")
        m = json.loads(archive.read("manifest.json"))
        if m["manifest_version"] != 2 or (version and m["version"] != version):
            raise ValueError("Invalid manifest or version mismatch")
        if len(m["description"]) > 132:
            raise ValueError("Manifest description is too long")
        refs = set(m["background"]["scripts"]) | set(m["icons"].values()) | set(m["browser_action"]["default_icon"].values()) | {m["browser_action"]["default_popup"]} | set(m.get("web_accessible_resources", []))
        for cs in m["content_scripts"]:
            refs.update(cs.get("js", []))
            refs.update(cs.get("css", []))
        import posixpath
        for name in files:
            if name.endswith(".html"):
                parser = Links()
                parser.feed(archive.read(name).decode("utf-8"))
                for rel in parser.files:
                    refs.add(posixpath.normpath(posixpath.join(posixpath.dirname(name), rel)))
        if not refs <= files:
            raise ValueError("Missing package files: " + ", ".join(sorted(refs-files)))
        if orion:
            if "browser_specific_settings" in m or len(m["content_scripts"]) != 1:
                raise ValueError("Unexpected Orion manifest structure")
            required = {"userscripts/core.js", "userscripts/run.js", "userscripts/manage.html", "userscripts/manage.js", "userscripts/manage.css", "userscripts/updates.js", "userscripts/vendor/acorn.js", "userscripts/vendor/acorn.LICENSE", "userscripts/shiki.user.js"}
            if not required <= files or not {"userscripts/core.js", "userscripts/run.js"} <= set(m["content_scripts"][0]["js"]):
                raise ValueError("Userscript module missing from Orion archive")
        elif any(n.startswith("userscripts/") for n in files):
            raise ValueError("Userscripts must not be included in Firefox package")
        print(f"Verified package: {m['version']}, {len(files)} files, root manifest")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("--version")
    parser.add_argument("--firefox", action="store_true")
    args = parser.parse_args()
    verify_package(args.path, args.version, orion=not args.firefox)
