"""Prueft die ausgelieferte Website auf Fehler, die schon einmal live waren.

Aufruf: python3 tests/test_website_integrity.py
"""

import html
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


    def test_reworked_articles_have_short_titles(self):
        for page in (p for p in POSTS if 'id="app-hinweis"' in read(p)):
            title = html.unescape(re.search(r"<title>([^<]*)</title>", read(page)).group(1))
            self.assertLessEqual(len(title), 60, (page.name, title))
            self.assertNotIn("Nachhilfe Mentor Blog", title, page.name)

    def test_line_breaks_are_closed(self):
        hits = [p.name for p in POSTS if re.search(r"<br[^\s/>]", read(p))]
        self.assertEqual(hits, [])

    def test_app_hint_is_complete(self):
        hinted = [p for p in POSTS if 'id="app-hinweis"' in read(p)]
        self.assertGreaterEqual(len(hinted), 12)
        for page in hinted:
            text = read(page)
            block = re.search(r'<section class="app-hint".*?</section>', text, re.S).group(0)
            for needle in ("apps.apple.com/de/app/nachhilfe-mentor/id6740411879",
                           "com.thuemmlerai.nachhilfementor", "/onewebmedia/qr-app.svg",
                           "In eigener Sache", "Abo optional"):
                self.assertIn(needle, block, page.name)
            for anchor in re.findall(r'href="#([^"]+)"', text):
                self.assertEqual(text.count(f'id="{anchor}"'), 1, (page.name, anchor))

    def test_end_block_offers_both_stores_on_every_device(self):
        css = read(ROOT / "blog" / "blog.css")
        self.assertNotRegex(css, r"\.os-(ios|android) \.blog-cta")
        for page in (p for p in POSTS if 'class="blog-cta' in read(p)):
            block = read(page).split('class="blog-cta', 1)[1]
            self.assertIn("play.google.com", block, page.name)
            self.assertIn("apps.apple.com", block, page.name)

    def test_privacy_policy_translations_match(self):
        pages = {
            "datenschutzerklaerung.html": ("Dezember 2026", "Herkunftsangabe"),
            "privacy-policy.html": ("December 2026", "source label"),
            "politique-de-confidentialite.html": ("décembre 2026", "indication de provenance"),
        }
        numbers = {}
        for name, needles in pages.items():
            text = read(ROOT / name)
            for needle in needles:
                self.assertIn(needle, text, name)
            plain = re.sub(r"<[^>]+>", "\n", text)
            numbers[name] = set(re.findall(r"^\s*(\d{1,2}(?:\.\d{1,2})?)\.? +\S", plain, re.M))
        german = numbers.pop("datenschutzerklaerung.html")
        # Hosting (5.1), Handschrift-Generator (5.4) und der letzte Abschnitt.
        self.assertGreaterEqual(german, {"5.1", "5.4", "16"})
        for name, found in numbers.items():
            self.assertEqual(found, german, name)

    def test_qr_target_exists(self):
        self.assertTrue((ROOT / "onewebmedia" / "qr-app.svg").exists())
        page = read(ROOT / "app" / "index.html")
        self.assertIn('id="app-ios"', page)
        self.assertIn('id="app-android"', page)
        self.assertIn("noindex", page)


if __name__ == "__main__":
    unittest.main()
