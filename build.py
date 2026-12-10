import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
FILES = ["background.js", "content.js", "i18n.js", "popup.html", "popup.css", "popup.js", "logo.svg", "LICENSE"]
ICONS = ["icons/16.png", "icons/48.png", "icons/128.png"]
DROP_KEY = {"chrome": "scripts", "firefox": "service_worker"}


def manifest_for(target):
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    manifest["background"].pop(DROP_KEY[target])
    if target == "chrome":
        manifest.pop("browser_specific_settings")
    return json.dumps(manifest, indent=2, ensure_ascii=False)


def build(target):
    out = ROOT / "dist"
    out.mkdir(exist_ok=True)
    path = out / f"dropwarden-{target}.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", manifest_for(target))
        for name in FILES + ICONS:
            archive.write(ROOT / name, name)
    return path


for target in DROP_KEY:
    print(build(target))
