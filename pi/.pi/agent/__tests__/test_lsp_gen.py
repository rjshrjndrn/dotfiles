"""Spec for omp-lib/lsp_gen.py: curated table + Helix languages.toml -> pi-lsp lsp.servers.

Run: python3 -m unittest discover -s pi/.pi/agent/__tests__ -p 'test_*.py'
"""

import io
import json
import sys
import tempfile
import tomllib
import unittest
from contextlib import redirect_stderr
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "omp-lib"))

import lsp_gen

HELIX = tomllib.loads((HERE / "fixtures/lsp-gen/helix.toml").read_text())


def table(servers):
    return {"helix_commit": "abc123", "servers": servers}


def build(servers):
    return lsp_gen.build_servers(table(servers), HELIX)


class EntryShape(unittest.TestCase):
    def test_entry_runs_server_through_mise_x(self):  # rule 1; no config: a repo's mise.toml can run a command
        out = build({"go": {"tools": ["go:golang.org/x/tools/gopls@0.25.0"], "helix": "gopls", "languages": ["go"]}})
        self.assertEqual(out["go"]["command"], "mise")
        self.assertEqual(out["go"]["args"], ["--no-config", "x", "go:golang.org/x/tools/gopls@0.25.0", "--", "gopls"])

    def test_helix_name_defaults_to_server_id(self):  # rule 1
        out = build({"ruff": {"tools": ["aqua:astral-sh/ruff@0.17.7"], "languages": ["python"]}})
        self.assertEqual(out["ruff"]["args"], ["--no-config", "x", "aqua:astral-sh/ruff@0.17.7", "--", "ruff", "server"])

    def test_table_overrides_command_and_args(self):  # rule 2
        out = build({"typescript": {"tools": ["npm:typescript@7.0.2"], "command": "tsc",
                                    "args": ["--lsp", "--stdio"], "languages": ["go"]}})
        self.assertEqual(out["typescript"]["args"], ["--no-config", "x", "npm:typescript@7.0.2", "--", "tsc", "--lsp", "--stdio"])

    def test_more_than_one_tool_keeps_order(self):  # rule 3
        out = build({"bash": {"tools": ["npm:bash-language-server@5.8.1", "aqua:koalaman/shellcheck@0.12.0"],
                              "helix": "bash-language-server", "languages": ["bash"]}})
        self.assertEqual(out["bash"]["args"][:5],
                         ["--no-config", "x", "npm:bash-language-server@5.8.1", "aqua:koalaman/shellcheck@0.12.0", "--"])


class ServerSettings(unittest.TestCase):
    def test_table_settings_pass_through(self):  # rule 9
        cfg = {"basedpyright": {"analysis": {"typeCheckingMode": "standard"}}}
        out = build({"ruff": {"tools": ["t@1"], "languages": ["python"], "settings": cfg}})
        self.assertEqual(out["ruff"]["settings"], cfg)

    def test_no_settings_key_when_table_has_none(self):  # rule 9
        out = build({"ruff": {"tools": ["t@1"], "languages": ["python"]}})
        self.assertNotIn("settings", out["ruff"])


class Languages(unittest.TestCase):
    def langs(self, name):
        return build({"s": {"tools": ["t@1"], "helix": "ruff", "languages": [name]}})["s"]["languages"]

    def test_types_become_extensions_and_plain_globs_become_file_names(self):  # rule 4a, 4b, 4c, 4e, 4f
        self.assertEqual(self.langs("python"),
                         [{"extensions": [".py", ".pyi"], "fileNames": [".pythonrc"], "languageId": "python"}])

    def test_language_id_comes_from_helix(self):  # rule 4d
        self.assertEqual(self.langs("hcl"), [{"extensions": [".tf"], "languageId": "terraform"}])

    def test_brace_glob_expands_to_file_names(self):  # rule 4h
        # "{a,b}*.json" keeps a wildcard and "{x,y}/z.json" has a "/": both are dropped.
        self.assertEqual(self.langs("jsonc"),
                         [{"extensions": [".jsonc"],
                           "fileNames": ["tsconfig.json", "jsconfig.json", "bun.lock"],
                           "languageId": "jsonc"}])

    def test_file_name_after_a_shadowing_extension_is_an_error(self):  # rule 10
        # pi-lsp takes the first language that matches, so ".json" would hide tsconfig.json.
        with self.assertRaisesRegex(lsp_gen.GenError, r"tsconfig\.json.*json.*first"):
            build({"s": {"tools": ["t@1"], "helix": "ruff", "languages": ["json", "jsonc"]}})

    def test_file_name_before_the_extension_is_fine(self):  # rule 10
        langs = build({"s": {"tools": ["t@1"], "helix": "ruff", "languages": ["jsonc", "json"]}})["s"]["languages"]
        self.assertEqual([lang["languageId"] for lang in langs], ["jsonc", "json"])

    def test_language_with_nothing_left_is_an_error(self):  # rule 4g
        with self.assertRaisesRegex(lsp_gen.GenError, "only-dropped"):
            self.langs("only-dropped")


class RootMarkers(unittest.TestCase):
    def roots(self, languages):
        return build({"s": {"tools": ["t@1"], "helix": "ruff", "languages": languages}})["s"]["rootMarkers"]

    def test_union_of_roots_in_first_seen_order_then_git(self):  # rule 5
        self.assertEqual(self.roots(["python", "python-stub"]),
                         ["pyproject.toml", "setup.py", "pyrightconfig.json", ".git"])

    def test_no_roots_gives_git_only(self):  # rule 5
        self.assertEqual(self.roots(["bash"]), [".git"])

    def test_git_is_not_repeated(self):  # rule 5
        self.assertEqual(self.roots(["hcl"]), [".terraform", ".git"])


class Errors(unittest.TestCase):
    def test_unknown_helix_server(self):  # rule 6a
        with self.assertRaisesRegex(lsp_gen.GenError, "nope"):
            build({"nope": {"tools": ["t@1"], "languages": ["go"]}})

    def test_unknown_language(self):  # rule 6b
        with self.assertRaisesRegex(lsp_gen.GenError, "klingon"):
            build({"gopls": {"tools": ["t@1"], "languages": ["klingon"]}})

    def test_unpinned_tools(self):  # rule 6c
        for tool in ["aqua:astral-sh/ruff", "ruff@latest", "ruff@"]:
            with self.subTest(tool=tool), self.assertRaisesRegex(lsp_gen.GenError, "pin"):
                build({"ruff": {"tools": [tool], "languages": ["python"]}})

    def test_missing_tools_or_languages(self):  # rule 6d
        for bad in [{"languages": ["go"]}, {"tools": ["t@1"]}, {"tools": [], "languages": ["go"]}]:
            with self.subTest(bad=bad), self.assertRaises(lsp_gen.GenError):
                build({"gopls": bad})


def pi_format(obj):
    return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


SERVERS = {"zeta": {"command": "mise"}, "alpha": {"command": "mise"}}


class Settings(unittest.TestCase):

    def test_servers_sorted_and_output_stable(self):  # rule 7
        raw = pi_format({"a": 1})
        once = lsp_gen.render_settings(raw, SERVERS)
        self.assertEqual(list(json.loads(once)["lsp"]["servers"]), ["alpha", "zeta"])
        self.assertEqual(lsp_gen.render_settings(once, SERVERS), once)

    def test_other_keys_unchanged(self):  # rule 8
        raw = pi_format({"b": [1, "é"], "lsp": {"timeouts": {"diagnosticsMs": 5000}, "servers": {"old": {}}}, "a": {"x": True}})
        out = json.loads(lsp_gen.render_settings(raw, SERVERS))
        self.assertEqual(list(out), ["b", "lsp", "a"])
        self.assertEqual(out["b"], [1, "é"])
        self.assertEqual(out["a"], {"x": True})
        self.assertEqual(out["lsp"]["timeouts"], {"diagnosticsMs": 5000})
        self.assertNotIn("old", out["lsp"]["servers"])

    def test_same_servers_give_same_bytes(self):  # rule 8
        raw = pi_format({"b": "é", "lsp": {"servers": {"alpha": {"command": "mise"}, "zeta": {"command": "mise"}}}})
        self.assertEqual(lsp_gen.render_settings(raw, SERVERS), raw)


class Cli(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.settings = self.dir / "settings.json"
        self.settings.write_text(pi_format({"keep": 1}))
        self.helix = HERE / "fixtures/lsp-gen/helix.toml"

    def run_cli(self, table_text):
        t = self.dir / "table.toml"
        t.write_text(table_text)
        err = io.StringIO()
        with redirect_stderr(err):
            code = lsp_gen.main(["--table", str(t), "--helix", str(self.helix), "--settings", str(self.settings)])
        return code, err.getvalue()

    def test_writes_settings_on_success(self):
        code, _ = self.run_cli('helix_commit = "abc"\n[servers.gopls]\ntools = ["t@1"]\nlanguages = ["go"]\n')
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(self.settings.read_text())["lsp"]["servers"]["gopls"]["command"], "mise")

    def test_error_writes_nothing(self):  # rule 6
        before = self.settings.read_text()
        code, err = self.run_cli('helix_commit = "abc"\n[servers.gopls]\ntools = ["t"]\nlanguages = ["go"]\n')
        self.assertEqual(code, 1)
        self.assertIn("pin", err)
        self.assertEqual(self.settings.read_text(), before)


if __name__ == "__main__":
    unittest.main()
