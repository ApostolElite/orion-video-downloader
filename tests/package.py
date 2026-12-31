"""Regression: reject an outer artifact ZIP and verify both real packages."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from verify_package import verify_package

version = json.loads(Path("manifest.json").read_text())["version"]
subprocess.run([sys.executable, "scripts/build.py"], check=True)
subprocess.run([sys.executable, "scripts/build.py", "--firefox"], check=True)
orion = Path("dist/OrionVideoDownloader.zip")
verify_package(orion, version)
verify_package(Path(f"dist/OrionVideoDownloader-Firefox-v{version}.zip"), version, orion=False)
with tempfile.TemporaryDirectory() as tmp:
    outer = Path(tmp) / "outer.zip"
    with ZipFile(outer, "w") as archive:
        archive.write(orion, orion.name)
    try:
        verify_package(outer, version)
    except ValueError as exc:
        assert "Missing manifest.json" in str(exc)
    else:
        raise AssertionError("Nested ZIP must be rejected")
print("Installer package regression tests passed")
