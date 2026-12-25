"""Write pi-lsp "lsp.servers" from a curated table and Helix languages.toml.

Each server runs through "mise --no-config x <pinned tools> -- <command>", so mise installs it
on first use. Launch data (command, args, file types, roots) comes from Helix.
Spec: __tests__/test_lsp_gen.py. Run: make pi-lsp-gen
"""

from __future__ import annotations

import argparse
import itertools
import json
import re
import sys
import tomllib
import urllib.request
from pathlib import Path
from typing import Any

HELIX_URL = "https://raw.githubusercontent.com/helix-editor/helix/{commit}/languages.toml"
CACHE = Path.home() / ".cache/pi-lsp-gen"
WILDCARDS = set("*?[{")


class GenError(Exception):
    pass


def _check_pinned(server_id: str, tools: list[str]) -> None:
    for tool in tools:
        _, _, version = tool.rpartition("@")
        if "@" not in tool or version in ("", "latest"):
            raise GenError(f"{server_id}: tool {tool!r} must pin a version (tool@x.y)")


def _expand_braces(glob: str) -> list[str]:
    """"{t,j}sconfig.json" -> ["tsconfig.json", "jsconfig.json"]. No nesting."""
    parts = re.split(r"\{([^{}]*)\}", glob)
    choices = [[p] if i % 2 == 0 else p.split(",") for i, p in enumerate(parts)]
    return ["".join(c) for c in itertools.product(*choices)]


def _check_shadowed(server_id: str, mapped: list[dict[str, Any]]) -> None:
    seen_ext: dict[str, str] = {}
    for lang in mapped:
        for file_name in lang.get("fileNames", []):
            ext = Path(file_name).suffix
            if ext in seen_ext:
                raise GenError(f"{server_id}: {file_name} matches {seen_ext[ext]} ({ext}) first;"
                               f" list {lang['languageId']} before {seen_ext[ext]}")
        for ext in lang.get("extensions", []):
            seen_ext.setdefault(ext, lang["languageId"])


def _language(name: str, lang: dict[str, Any]) -> dict[str, Any]:
    extensions, file_names = [], []
    for ft in lang.get("file-types", []):
        if isinstance(ft, str):
            if "." not in ft:  # pi-lsp matches extname(), so "js.map" never matches
                extensions.append(f".{ft}")
        else:
            for glob in _expand_braces(ft["glob"]):
                if "/" not in glob and not WILDCARDS & set(glob):  # pi-lsp matches the basename
                    file_names.append(glob)
    if not extensions and not file_names:
        raise GenError(f"language {name!r}: no file type that pi-lsp can match")
    out: dict[str, Any] = {}
    if extensions:
        out["extensions"] = extensions
    if file_names:
        out["fileNames"] = file_names
    out["languageId"] = lang.get("language-id") or name
    return out


def build_servers(table: dict[str, Any], helix: dict[str, Any]) -> dict[str, Any]:
    helix_servers = helix.get("language-server", {})
    helix_langs = {lang["name"]: lang for lang in helix.get("language", [])}
    servers: dict[str, Any] = {}
    for server_id, spec in table.get("servers", {}).items():
        tools, languages = spec.get("tools"), spec.get("languages")
        if not tools or not languages:
            raise GenError(f"{server_id}: needs non-empty tools and languages")
        _check_pinned(server_id, tools)

        if "command" in spec:
            command, args = spec["command"], spec.get("args", [])
        else:
            name = spec.get("helix", server_id)
            if name not in helix_servers:
                raise GenError(f"{server_id}: Helix has no language server {name!r}")
            command, args = helix_servers[name]["command"], helix_servers[name].get("args", [])

        mapped, roots = [], []
        for lang_name in languages:
            if lang_name not in helix_langs:
                raise GenError(f"{server_id}: Helix has no language {lang_name!r}")
            lang = helix_langs[lang_name]
            mapped.append(_language(lang_name, lang))
            roots += [r for r in lang.get("roots", []) if r not in roots and r != ".git"]
        _check_shadowed(server_id, mapped)  # pi-lsp takes the first language that matches

        servers[server_id] = {
            "command": "mise",
            # Without the flag, mise runs exec() of the repo's mise.toml and then trusts the folder.
            "args": ["--no-config", "x", *tools, "--", command, *args],
            "languages": mapped,
            "rootMarkers": [*roots, ".git"],
        }
        if "settings" in spec:  # sent to the server via workspace/configuration
            servers[server_id]["settings"] = spec["settings"]
    return servers


def render_settings(raw: str, servers: dict[str, Any]) -> str:
    settings = json.loads(raw)
    settings.setdefault("lsp", {})["servers"] = dict(sorted(servers.items()))
    return json.dumps(settings, indent=2, ensure_ascii=False) + "\n"


def _load_helix(arg: str | None, commit: str) -> dict[str, Any]:
    if arg:
        return tomllib.loads(Path(arg).read_text())
    cached = CACHE / f"helix-{commit}.toml"
    if not cached.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(HELIX_URL.format(commit=commit), timeout=30) as r:
            cached.write_bytes(r.read())
    return tomllib.loads(cached.read_text())


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Write pi-lsp lsp.servers from a curated table.")
    p.add_argument("--table", required=True, help="curated table (lsp-servers.toml)")
    p.add_argument("--settings", required=True, help="pi settings.json to update")
    p.add_argument("--helix", help="local Helix languages.toml (default: download the pinned commit)")
    a = p.parse_args(argv)
    try:
        table = tomllib.loads(Path(a.table).read_text())
        servers = build_servers(table, _load_helix(a.helix, table["helix_commit"]))
        settings = Path(a.settings)
        settings.write_text(render_settings(settings.read_text(), servers))
    except (GenError, KeyError, OSError, tomllib.TOMLDecodeError) as e:
        print(f"lsp_gen: {e}", file=sys.stderr)
        return 1
    print(f"lsp_gen: wrote {len(servers)} servers to {settings}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
