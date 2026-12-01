#!/usr/bin/env python3
"""Package webos/dist/ into a spec-compliant LG webOS .ipk archive and optional Homebrew manifest.

Pure Python 3 implementation with zero external SDK (ares-package) dependency.
Produces a standard Debian/opkg `ar` archive containing:
  - debian-binary (2.0\\n)
  - control.tar.gz (./control with webOS-Package-Format-Version: 2)
  - data.tar.gz (./usr/palm/applications/<appId>/...)
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import time

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT = ROOT / "webos" / "dist"
DEFAULT_SERVICE_INPUT = ROOT / "webos" / "dist-service"
DEFAULT_OUTPUT = ROOT / "release" / "axotube.ipk"
REPO_URL = "https://github.com/TizenDroid/axotube"
ICON_URI = "https://raw.githubusercontent.com/TizenDroid/axotube/main/webos/largeIcon.png"


def _make_tar_gz(entries, mtime: int) -> bytes:
    """Create a deterministic gzipped POSIX/ustar tar archive from (arcname, data_or_None, mode) tuples."""
    tar_buf = io.BytesIO()
    with tarfile.open(fileobj=tar_buf, mode="w", format=tarfile.USTAR_FORMAT) as tf:
        for arcname, payload, mode in entries:
            info = tarfile.TarInfo(name=arcname)
            info.mtime = mtime
            info.uid = 0
            info.gid = 0
            info.uname = "root"
            info.gname = "root"
            info.mode = mode
            if payload is None:
                info.type = tarfile.DIRTYPE
                info.size = 0
                tf.addfile(info)
            else:
                info.type = tarfile.REGTYPE
                info.size = len(payload)
                tf.addfile(info, io.BytesIO(payload))
    gz_buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=gz_buf, compresslevel=9, mtime=mtime) as gz:
        gz.write(tar_buf.getvalue())
    return gz_buf.getvalue()


def _ar_member(name: str, payload: bytes, mtime: int) -> bytes:
    """Encode a single member in standard Debian/opkg `ar` format."""
    if len(name) > 16:
        raise ValueError("ar member name exceeds 16 characters: %s" % name)
    header = (
        f"{name:<16}"
        f"{mtime:<12d}"
        f"{0:<6d}"
        f"{0:<6d}"
        f"{'100644':<8}"
        f"{len(payload):<10d}"
        "`\n"
    ).encode("ascii")
    if len(header) != 60:
        raise ValueError("Invalid ar header length: %d" % len(header))
    padding = b"\n" if len(payload) % 2 == 1 else b""
    return header + payload + padding


def build_ipk(
    input_dir: Path,
    output_path: Path,
    manifest_path: Path | None = None,
    ipk_url: str | None = None,
    service_dir: Path | None = DEFAULT_SERVICE_INPUT,
) -> dict:
    appinfo_file = input_dir / "appinfo.json"
    if not appinfo_file.is_file():
        raise FileNotFoundError(
            "Missing %s; run `npm run build:webos` first" % appinfo_file
        )

    appinfo = json.loads(appinfo_file.read_text(encoding="utf-8"))
    app_id = appinfo.get("id")
    version = appinfo.get("version")
    title = appinfo.get("title", "AxoTube")
    vendor = appinfo.get("vendor", "AxoTube")
    app_type = appinfo.get("type", "web")
    if not app_id or not version:
        raise ValueError("webos/dist/appinfo.json must define 'id' and 'version'")

    root_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    if version != root_version:
        raise ValueError(
            "webOS appinfo.json version (%s) does not match package.json (%s)"
            % (version, root_version)
        )

    required_files = (
        "appinfo.json",
        "index.html",
        "index.js",
        "icon.png",
        "largeIcon.png",
        "splash.png",
        "webOSUserScripts/userScript.js",
    )
    for rel in required_files:
        p = input_dir / rel
        if not p.is_file() or p.stat().st_size == 0:
            raise FileNotFoundError("webOS dist missing %s; run `npm run build:webos`" % rel)

    mtime = int(time.time())

    # Collect app files under input_dir with normalized POSIX paths matching `ares-package`:
    #   - No leading `./` on tar paths and no `.` root directory entry.
    #   - Ship only `webOSUserScripts/userScript.js` in the IPK (avoid duplicating the 570 KB
    #     legacy bundle or exposing ES2020 `userScript.modern.js` to older webOS auto-injectors).
    #   - Include `usr/palm/packages/<app_id>/packageinfo.json` required by webOS `appinstalld2`.
    skip_rel_paths = {
        "webOSUserScripts/userScript.legacy.js",
        "webOSUserScripts/userScript.modern.js",
    }
    file_paths = sorted(
        p for p in input_dir.rglob("*")
        if p.is_file() and p.relative_to(input_dir).as_posix() not in skip_rel_paths
    )
    app_prefix = f"usr/palm/applications/{app_id}"
    pkg_prefix = f"usr/palm/packages/{app_id}"

    dir_set = {
        "usr",
        "usr/palm",
        "usr/palm/applications",
        "usr/palm/packages",
        app_prefix,
        pkg_prefix,
    }
    data_files = []
    total_bytes = 0
    for fp in file_paths:
        rel_posix = fp.relative_to(input_dir).as_posix()
        parent_parts = rel_posix.split("/")[:-1]
        cur = app_prefix
        for part in parent_parts:
            cur = f"{cur}/{part}"
            dir_set.add(cur)
        payload = fp.read_bytes()
        total_bytes += len(payload)
        data_files.append((f"{app_prefix}/{rel_posix}", payload, 0o644))

    services_list: list[str] = []
    if service_dir is not None and (service_dir / "services.json").is_file():
        svc_desc = json.loads((service_dir / "services.json").read_text(encoding="utf-8"))
        service_id = svc_desc.get("id")
        if not service_id:
            raise ValueError("webOS service services.json must define 'id'")
        svc_prefix = f"usr/palm/services/{service_id}"
        dir_set.add("usr/palm/services")
        dir_set.add(svc_prefix)
        svc_files = sorted(p for p in service_dir.rglob("*") if p.is_file())
        for fp in svc_files:
            rel_posix = fp.relative_to(service_dir).as_posix()
            parent_parts = rel_posix.split("/")[:-1]
            cur = svc_prefix
            for part in parent_parts:
                cur = f"{cur}/{part}"
                dir_set.add(cur)
            payload = fp.read_bytes()
            total_bytes += len(payload)
            data_files.append((f"{svc_prefix}/{rel_posix}", payload, 0o644))
        services_list.append(service_id)

    packageinfo_obj: dict = {"id": app_id, "version": version, "app": app_id}
    if services_list:
        packageinfo_obj["services"] = services_list
    packageinfo_bytes = (json.dumps(packageinfo_obj, indent=2) + "\n").encode("utf-8")
    total_bytes += len(packageinfo_bytes)
    data_files.append((f"{pkg_prefix}/packageinfo.json", packageinfo_bytes, 0o644))

    data_entries = [(d, None, 0o755) for d in sorted(dir_set)] + sorted(data_files, key=lambda x: x[0])
    data_tar_gz = _make_tar_gz(data_entries, mtime)

    control_text = (
        f"Package: {app_id}\n"
        f"Version: {version}\n"
        f"Section: misc\n"
        f"Priority: optional\n"
        f"Architecture: all\n"
        f"Installed-Size: {total_bytes}\n"
        f"Maintainer: {vendor} <nobody@example.com>\n"
        f"Description: {title} - YouTube TV client for LG webOS\n"
        f"webOS-Package-Format-Version: 2\n"
        f"webOS-Packager-Version: x.y.x\n"
    ).encode("utf-8")
    control_tar_gz = _make_tar_gz([("control", control_text, 0o644)], mtime)

    debian_binary = b"2.0\n"

    ar_bytes = (
        b"!<arch>\n"
        + _ar_member("debian-binary", debian_binary, mtime)
        + _ar_member("control.tar.gz", control_tar_gz, mtime)
        + _ar_member("data.tar.gz", data_tar_gz, mtime)
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(ar_bytes)
    sha256_hex = hashlib.sha256(ar_bytes).hexdigest()

    manifest = None
    if manifest_path is not None:
        manifest = {
            "id": app_id,
            "version": version,
            "type": app_type,
            "title": title,
            "iconUri": ICON_URI,
            "sourceUrl": REPO_URL,
            "rootRequired": False,
            "ipkUrl": ipk_url if ipk_url else output_path.name,
            "ipkHash": {
                "sha256": sha256_hex,
            },
        }
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    print(
        "Packaged webOS IPK %s (%s %s, %d bytes, sha256 %s)"
        % (output_path, app_id, version, len(ar_bytes), sha256_hex[:12])
    )
    if manifest_path is not None:
        print("Wrote Homebrew manifest %s" % manifest_path)
    return {"output": str(output_path), "sha256": sha256_hex, "manifest": manifest}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT, help="Staged webOS dist directory")
    parser.add_argument("--service-dir", type=Path, default=DEFAULT_SERVICE_INPUT, help="Staged webOS service directory")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="Output .ipk file path")
    parser.add_argument("--manifest", type=Path, default=None, help="Optional Homebrew Channel manifest JSON path")
    parser.add_argument("--ipk-url", type=str, default=None, help="ipkUrl field written to the manifest")
    args = parser.parse_args()
    try:
        build_ipk(
            input_dir=args.input.resolve(),
            output_path=args.output.resolve(),
            manifest_path=args.manifest.resolve() if args.manifest else None,
            ipk_url=args.ipk_url,
            service_dir=args.service_dir.resolve() if args.service_dir else None,
        )
    except (OSError, ValueError, KeyError) as exc:
        print("IPK packaging error: %s" % exc, file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
