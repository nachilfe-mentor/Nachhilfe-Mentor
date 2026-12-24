"""Prueft die ausgelieferte Website auf Fehler, die schon einmal live waren.

Aufruf: python3 tests/test_website_integrity.py
"""

import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = re.compile(r"<script(?![^>]*\bsrc=)([^>]*)>(.*?)</script>", re.S)
LEARNING = sorted((ROOT / "lernmaterialien").rglob("*.html"))
POSTS = sorted((ROOT / "blog" / "posts").glob("*.html"))
HOME = [ROOT / "index.html", ROOT / "en" / "index.html"]


def read(path):
    return path.read_text(encoding="utf-8", errors="replace")


class WebsiteIntegrity(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "node fehlt")
    def test_inline_scripts_parse(self):
        broken = []
        with tempfile.TemporaryDirectory() as tmp:
            for page in LEARNING + POSTS + HOME:
                for attrs, code in SCRIPT.findall(read(page)):
                    if "json" in attrs or not code.strip():
                        continue
                    target = Path(tmp) / ("s.mjs" if "module" in attrs else "s.js")
                    target.write_text(code, encoding="utf-8")
                    if subprocess.run(["node", "--check", str(target)], capture_output=True).returncode:
                        broken.append(str(page.relative_to(ROOT)))
        self.assertEqual(broken, [])

    def test_structured_data_is_valid_json(self):
        broken = []
        for page in LEARNING + POSTS + HOME:
            for attrs, code in SCRIPT.findall(read(page)):
                if "ld+json" in attrs:
                    try:
                        json.loads(code)
                    except ValueError as error:
                        broken.append((str(page.relative_to(ROOT)), str(error)))
        self.assertEqual(broken, [])

    def test_internal_links_exist(self):
        broken = []
        for page in LEARNING + POSTS:
            for href in re.findall(r'<a\b[^>]*?href=["\']([^"\']*)["\']', read(page)):
                path = href.split("#")[0].split("?")[0]
                if not path or re.match(r"[a-z]+:|//", path) or "$" in path or "{" in path:
                    continue
                target = ROOT / path.lstrip("/") if path.startswith("/") else page.parent / path
                if not (target.exists() or target.with_name(target.name + ".html").exists()):
                    broken.append((str(page.relative_to(ROOT)), path))
        self.assertEqual(broken, [])

    def test_no_hardcoded_api_keys(self):
        pattern = re.compile(r"(?:KEY|TOKEN|SECRET|PASSWORD)\s*=\s*[\"'][A-Za-z0-9_\-]{32,}[\"']")
        hits = [str(p.relative_to(ROOT)) for p in ROOT.rglob("*.py")
                if ".git" not in p.parts and pattern.search(read(p))]
        self.assertEqual(hits, [])

    def test_home_has_no_animated_marketing_counters(self):
        for page in HOME:
            self.assertNotIn("data-count=", read(page), page.name)

    def test_app_pages_carry_smart_app_banner(self):
        missing = [str(p.relative_to(ROOT)) for p in LEARNING + POSTS + HOME
                   if 'name="apple-itunes-app" content="app-id=6740411879"' not in read(p)]
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
