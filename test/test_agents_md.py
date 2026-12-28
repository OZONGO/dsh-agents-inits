"""Unit tests for scripts/agents_md.py (stdlib only)."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
FIXTURES = Path(__file__).resolve().parent / "fixtures"

sys.path.insert(0, str(SCRIPTS))
import agents_md  # noqa: E402


def run_cli(*argv):
    return subprocess.run(
        [sys.executable, str(SCRIPTS / "agents_md.py"), *map(str, argv)],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )


class ParsingTests(unittest.TestCase):
    def test_sections_ignore_fenced_headings(self):
        text = "# Title\n\n## Build\n\n```\n# not a heading\n```\n\n### Sub\n"
        titles = [s["title"] for s in agents_md.parse_sections(text)]
        self.assertIn("Title", titles)
        self.assertIn("Build", titles)
        self.assertIn("Sub", titles)
        self.assertNotIn("not a heading", titles)

    def test_split_commands_strips_env_and_splits(self):
        self.assertEqual(
            agents_md.split_commands("FOO=1 npm test -- --watch && npm run lint"),
            ["npm test -- --watch", "npm run lint"],
        )

    def test_looks_like_path(self):
        self.assertEqual(agents_md.looks_like_path("src/ok.txt"), "src/ok.txt")
        self.assertEqual(agents_md.looks_like_path("@docs/GUIDE.md"), "docs/GUIDE.md")
        self.assertIsNone(agents_md.looks_like_path("npm test"))
        self.assertIsNone(agents_md.looks_like_path("https://example.com/a"))
        self.assertIsNone(agents_md.looks_like_path("src/*.ts"))


class VerifyCommandTests(unittest.TestCase):
    def test_pkg_script_ok_and_typo_hint(self):
        root = FIXTURES / "repo"
        status, note = agents_md.verify_pkg_script("npm", ["test"], root)
        self.assertEqual(status, "ok")
        self.assertIn("test", note)
        status, note = agents_md.verify_pkg_script("npm", ["testt"], root)
        self.assertEqual(status, "missing")
        self.assertIn("closest", note)
        self.assertIn('"test"', note)

    def test_make_target(self):
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "Makefile").write_text("test:\n\techo ok\n", encoding="utf-8")
            self.assertEqual(agents_md.verify_make(["test"], Path(td))[0], "ok")
            self.assertEqual(agents_md.verify_make(["nope"], Path(td))[0], "missing")


class CheckJsonTests(unittest.TestCase):
    def test_good_fixture_has_no_missing(self):
        result = run_cli("check", FIXTURES / "good-AGENTS.md", "--root", FIXTURES / "repo", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["summary"]["missing"], 0)
        self.assertGreater(data["summary"]["checked"], 0)

    def test_bad_fixture_reports_missing_and_suggestion(self):
        result = run_cli("check", FIXTURES / "bad-AGENTS.md", "--root", FIXTURES / "repo", "--json")
        self.assertEqual(result.returncode, 1)
        data = json.loads(result.stdout)
        self.assertGreaterEqual(data["summary"]["missing"], 1)
        self.assertTrue(any("closest" in row["note"] for row in data["checked"]))


class StatsJsonTests(unittest.TestCase):
    def test_stats_json_reports_over_budget(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "AGENTS.md"
            path.write_text("# T\n" + "\n".join(f"rule {i}" for i in range(150)), encoding="utf-8")
            result = run_cli("stats", path, "--json")
            self.assertEqual(result.returncode, 2, result.stderr)
            data = json.loads(result.stdout)
            self.assertTrue(data["overBudget"])
            self.assertEqual(data["lines"], 151)
            self.assertIn("findings", data)

    def test_stats_json_reports_smells(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "AGENTS.md"
            path.write_text("# T\n\nWrite clean code.\n", encoding="utf-8")
            result = run_cli("stats", path, "--json")
            data = json.loads(result.stdout)
            self.assertTrue(any(item["kind"] == "generic-advice" for item in data["findings"]))

    def test_negated_tool_name_is_not_lint_leakage(self):
        self.assertEqual(agents_md.collect_smells("eslint is not installed here\n"), [])
        self.assertTrue(agents_md.collect_smells("Use eslint for style\n"))

    def test_estimate_tokens_counts_cjk_per_char(self):
        self.assertGreater(agents_md.estimate_tokens("中文指令"), 0)
        self.assertEqual(agents_md.estimate_tokens(""), 0)


if __name__ == "__main__":
    unittest.main()
