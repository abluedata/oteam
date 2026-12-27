"""Package only the files the Oteam plugin loader needs."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import yaml

ROOT = Path(__file__).resolve().parent


def build() -> Path:
    manifest = yaml.safe_load((ROOT / "plugin.yaml").read_text(encoding="utf-8"))
    target = ROOT / "dist" / f"{manifest['id']}-{manifest['version']}.zip"
    target.parent.mkdir(exist_ok=True)
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
        for file in ("plugin.yaml", "main.py", "panel.js"):
            archive.write(ROOT / file, file)
    return target


if __name__ == "__main__":
    print(build())
