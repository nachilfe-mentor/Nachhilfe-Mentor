"""Tests fuer die Seiten hinter den Lyn-Links.

Aufruf im Wurzelverzeichnis der Webseite:
    python3 tests/test_lyn_link_pages.py -v

Die Browser-Tests brauchen Chrome oder Chromium (Pfad auch ueber CHROME_BIN).
Sie laden die Seiten von einem eigenen lokalen Server, ohne Netz.
Mit LYN_APP_DIR=<App-Ordner> wird das Code-Alphabet gegen die App geprueft.
"""

import fcntl
import functools
import json
import os
import re
import select
import shutil
import subprocess
import tempfile
import threading
import unittest
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
PAGES = ("einladung", "familie", "empfehlung", "falle")
CODE_PAGES = ("einladung", "familie", "empfehlung")
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
APP_ID = "YDNC3Z7M6B.com.thuemmlerai.nachhilfementor"
AASA = ROOT / ".well-known" / "apple-app-site-association"
CSS = ROOT / "styles" / "lyn-link.css"
JS = ROOT / "scripts" / "lyn-link.js"
STORE_LINKS = (
    "https://apps.apple.com/app/id6740411879",
    "https://play.google.com/store/apps/details?id=com.thuemmlerai.nachhilfementor",
)


def chrome_binary():
    candidates = [
        os.environ.get("CHROME_BIN"),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
    ]
    return next((c for c in candidates if c and os.path.exists(c)), None)


class Elements(HTMLParser):
    """Sammelt alle Elemente und den Text der Elemente mit id."""

    VOID = {"meta", "link", "img", "br", "input", "hr"}

    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.tags = []
        self.by_id = {}
        self.text = {}
        self._open = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.tags.append((tag, attrs))
        if "id" in attrs:
            self.by_id[attrs["id"]] = attrs
            self.text[attrs["id"]] = ""
        if tag not in self.VOID:
            self._open.append((tag, attrs.get("id")))

    def handle_endtag(self, tag):
        for index in range(len(self._open) - 1, -1, -1):
            if self._open[index][0] == tag:
                del self._open[index:]
                return

    def handle_data(self, data):
        for _, ident in self._open:
            if ident:
                self.text[ident] += data


def read(path):
    return path.read_text(encoding="utf-8")


class StaticTest(unittest.TestCase):
    def test_apple_app_site_association(self):
        data = json.loads(read(AASA))
        self.assertEqual(["applinks"], list(data))
        self.assertEqual(["details"], list(data["applinks"]))
        (detail,) = data["applinks"]["details"]
        self.assertEqual([APP_ID], detail["appIDs"])
        expected = {}
        for name in PAGES:
            rule = {"f": "?*"} if name == "falle" else {"c": "??????"}
            expected[f"/{name}/"] = rule
            expected[f"/{name}"] = rule
        found = {c["/"]: c.get("?") for c in detail["components"]}
        self.assertEqual(expected, found)
        self.assertFalse(any(c.get("exclude") for c in detail["components"]))
        self.assertLess(AASA.stat().st_size, 128 * 1024)

    def test_github_pages_serves_dot_folder(self):
        self.assertTrue((ROOT / ".nojekyll").is_file())
        if shutil.which("git") and (ROOT / ".git").exists():
            result = subprocess.run(
                ["git", "check-ignore", "-q", str(AASA.relative_to(ROOT))], cwd=ROOT)
            self.assertEqual(1, result.returncode, "AASA wird von .gitignore verschluckt")

    def test_assetlinks_never_carries_a_placeholder(self):
        path = ROOT / ".well-known" / "assetlinks.json"
        if path.exists():
            for entry in json.loads(read(path)):
                for print_ in entry["target"]["sha256_cert_fingerprints"]:
                    self.assertRegex(print_, r"^([0-9A-F]{2}:){31}[0-9A-F]{2}$")

    def test_pages_are_private_and_self_contained(self):
        for name in PAGES:
            with self.subTest(page=name):
                page = Elements(read(ROOT / name / "index.html"))
                metas = {a.get("name") or a.get("http-equiv"): a.get("content")
                         for t, a in page.tags if t == "meta"}
                self.assertIn("noindex", metas["robots"])
                self.assertEqual("no-referrer", metas["referrer"])
                csp = metas["Content-Security-Policy"]
                self.assertIn("default-src 'none'", csp)
                self.assertNotIn("unsafe", csp)
                for tag, attrs in page.tags:
                    for key in attrs:
                        self.assertFalse(key.startswith("on"), f"Ereignis-Attribut {key}")
                    self.assertNotIn("style", attrs)
                    if tag == "script":
                        self.assertEqual("/scripts/lyn-link.js", attrs.get("src"))
                    resource = attrs.get("src") if tag in ("script", "img", "iframe") else (
                        attrs.get("href") if tag == "link" else None)
                    if resource is not None:
                        self.assertRegex(resource, r"^/[^/]", "fremde Datei")
                        self.assertTrue((ROOT / resource.lstrip("/")).is_file(), resource)

    def test_links_store_legal_and_nothing_else(self):
        allowed = {"/", "/impressum.html", "/datenschutzerklaerung.html", *STORE_LINKS}
        for name in PAGES:
            with self.subTest(page=name):
                page = Elements(read(ROOT / name / "index.html"))
                links = {a["href"] for t, a in page.tags if t == "a"}
                self.assertEqual(allowed | {f"nachhilfementor://{name}"}, links)
        for legal in ("impressum.html", "datenschutzerklaerung.html"):
            self.assertTrue((ROOT / legal).is_file())

    def test_script_only_writes_text_and_sends_nothing(self):
        source = read(JS)
        for forbidden in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write",
                          "eval(", "Function(", "fetch(", "XMLHttpRequest", "sendBeacon",
                          "localStorage", "sessionStorage", "document.cookie", "import("):
            self.assertNotIn(forbidden, source)
        self.assertIn(f"[{ALPHABET}]{{6}}", source)

    def test_alphabet_matches_the_app(self):
        app = os.environ.get("LYN_APP_DIR")
        if not app:
            self.skipTest("LYN_APP_DIR nicht gesetzt")
        source = read(Path(app) / "lib" / "services" / "app_link.dart")
        self.assertEqual(ALPHABET, re.search(r"kLinkCodeAlphabet = '([^']+)'", source)[1])

    def test_each_page_stays_under_60_kb(self):
        for name in PAGES:
            with self.subTest(page=name):
                html = ROOT / name / "index.html"
                files = {html, CSS, JS}
                for tag, attrs in Elements(read(html)).tags:
                    resource = attrs.get("src") if tag == "img" else (
                        attrs.get("href") if tag == "link" else None)
                    if resource:
                        files.add(ROOT / resource.lstrip("/"))
                self.assertLess(sum(f.stat().st_size for f in files), 60 * 1024)

    def test_no_dashes_as_punctuation_and_no_purchase_prompt(self):
        for path in [CSS, JS, *(ROOT / n / "index.html" for n in PAGES)]:
            text = read(path)
            self.assertNotIn("\u2014", text, path.name)
            self.assertNotIn("\u2013", text, path.name)
        for name in PAGES:
            text = read(ROOT / name / "index.html").lower()
            for word in ("kaufen", "abo", "preis", "euro", "bessere noten", "münzen"):
                self.assertNotRegex(text, rf"\b{word}\b", name)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Browser:
    """Ein Chrome ohne Fenster, gesteuert ueber --remote-debugging-pipe."""

    def __init__(self, binary, profile):
        to_child, self._write = os.pipe()
        self._read, from_child = os.pipe()
        # Erst auf hohe Nummern legen, damit 3 und 4 sich nicht ueberschreiben.
        high_in = fcntl.fcntl(to_child, fcntl.F_DUPFD, 20)
        high_out = fcntl.fcntl(from_child, fcntl.F_DUPFD, 21)

        def wire():
            os.dup2(high_in, 3)
            os.dup2(high_out, 4)

        self.process = subprocess.Popen(
            [binary, "--headless=new", "--remote-debugging-pipe", "--no-first-run",
             "--disable-gpu", "--disable-background-networking",
             f"--user-data-dir={profile}"],
            preexec_fn=wire, close_fds=False,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for fd in (to_child, from_child, high_in, high_out):
            os.close(fd)
        self._buffer = b""
        self._id = 0
        self._events = []
        self.session = None
        target = self.send("Target.createTarget", url="about:blank")["targetId"]
        self.session = self.send("Target.attachToTarget", targetId=target,
                                 flatten=True)["sessionId"]
        self.send("Page.enable")

    def _message(self, timeout=60):
        while b"\0" not in self._buffer:
            if not select.select([self._read], [], [], timeout)[0]:
                raise TimeoutError("Chrome antwortet nicht")
            chunk = os.read(self._read, 65536)
            if not chunk:
                raise ConnectionError("Chrome wurde beendet")
            self._buffer += chunk
        raw, self._buffer = self._buffer.split(b"\0", 1)
        return json.loads(raw)

    def send(self, method, **params):
        self._id += 1
        message = {"id": self._id, "method": method, "params": params}
        if self.session:
            message["sessionId"] = self.session
        os.write(self._write, json.dumps(message).encode() + b"\0")
        while True:
            answer = self._message()
            if answer.get("id") == self._id:
                if "error" in answer:
                    raise RuntimeError(f"{method}: {answer['error']}")
                return answer["result"]
            self._events.append(answer.get("method"))

    def open(self, url):
        self._events.clear()
        self.send("Page.navigate", url=url)
        while "Page.loadEventFired" not in self._events:
            self._events.append(self._message().get("method"))

    def evaluate(self, expression):
        result = self.send("Runtime.evaluate", expression=expression,
                           returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in result:
            raise RuntimeError(result["exceptionDetails"]["text"])
        return result["result"].get("value")

    def close(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        os.close(self._read)
        os.close(self._write)


@unittest.skipUnless(chrome_binary(), "kein Chrome gefunden (CHROME_BIN setzen)")
class BrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = functools.partial(QuietHandler, directory=str(ROOT))
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        cls.profile = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.browser = Browser(chrome_binary(), cls.profile.name)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.server.shutdown()
        cls.server.server_close()
        cls.profile.cleanup()

    def load(self, path):
        self.browser.open(self.base + path)
        dom = self.browser.evaluate("document.documentElement.outerHTML")
        self.assertIn("ll-title", dom)
        return Elements(dom), dom

    def assert_code(self, name, query, code):
        page, _ = self.load(f"/{name}/{query}")
        self.assertEqual(code, page.text["ll-code"])
        self.assertNotIn("hidden", page.by_id["ll-code-box"])
        self.assertIn("hidden", page.by_id["ll-error"])
        self.assertNotIn("hidden", page.by_id["ll-open"])
        self.assertEqual(f"nachhilfementor://{name}?c={code}", page.by_id["ll-open"]["href"])
        self.assertNotIn("btn-primary", page.by_id["ll-store"]["class"])
        self.assertEqual("Der Knopf tut nichts?", page.text["ll-help"])

    def assert_incomplete(self, name, query):
        page, dom = self.load(f"/{name}/{query}")
        self.assertEqual("Link unvollständig", page.text["ll-title"])
        self.assertNotIn("hidden", page.by_id["ll-error"])
        self.assertIn("hidden", page.by_id["ll-open"])
        self.assertEqual(f"nachhilfementor://{name}", page.by_id["ll-open"]["href"])
        self.assertIn("btn-primary", page.by_id["ll-store"]["class"])
        if name != "falle":
            self.assertIn("hidden", page.by_id["ll-code-box"])
            self.assertEqual("", page.text["ll-code"])
        return page, dom

    def test_valid_code_on_every_code_page(self):
        for name in CODE_PAGES:
            with self.subTest(page=name):
                self.assert_code(name, "?c=ABC234", "ABC234")

    def test_lowercase_spaces_and_hyphen_are_normalised(self):
        self.assert_code("einladung", "?c=abc234", "ABC234")
        self.assert_code("familie", "?c=%20abc-234%20", "ABC234")

    def test_extra_parameters_do_not_disturb(self):
        self.assert_code("empfehlung", "?utm_source=chat&c=QRS456&fbclid=x", "QRS456")

    def test_address_without_slash_keeps_the_code(self):
        page, _ = self.load("/einladung?c=ABC234")
        self.assertEqual("ABC234", page.text["ll-code"])

    def test_missing_and_empty_code(self):
        for name in CODE_PAGES:
            with self.subTest(page=name):
                self.assert_incomplete(name, "")
        self.assert_incomplete("einladung", "?c=")
        self.assert_incomplete("einladung", "?C=ABC234")

    def test_wrong_code(self):
        for bad in ("ABC23", "ABC2345", "ABC230", "ABCO23", "ABC123", "ABCI23", "ABCL23",
                    "ABC23%C3%84", "ABC23%C5%BF", "A" * 40):
            with self.subTest(code=bad):
                self.assert_incomplete("einladung", f"?c={bad}")

    def test_code_twice(self):
        for query in ("?c=ABC234&c=ABC234", "?c=ABC234&c=XYZ789"):
            with self.subTest(query=query):
                self.assert_incomplete("familie", query)

    def test_script_in_parameter_stays_out_of_the_page(self):
        attack = quote('"><script>window.pwned=1</script><img src=x onerror=alert(1)>', safe="")
        for name, query in (("einladung", f"?c={attack}"), ("falle", f"?f={attack}"),
                            ("empfehlung", f"?c=ABC234&x={attack}")):
            with self.subTest(page=name):
                page, dom = self.load(f"/{name}/{query}")
                self.assertNotIn("pwned", dom)
                self.assertNotIn("onerror", dom)
                self.assertEqual(1, sum(1 for t, _ in page.tags if t == "script"))
                self.assertEqual(1, sum(1 for t, _ in page.tags if t == "img"))

    def test_trap_link(self):
        page, _ = self.load("/falle/?f=m78-01&utm_source=x")
        self.assertEqual("nachhilfementor://falle?f=m78-01", page.by_id["ll-open"]["href"])
        self.assertNotIn("hidden", page.by_id["ll-open"])
        self.assertIn("hidden", page.by_id["ll-error"])
        self.assertNotIn("ll-code", page.by_id)

    def test_trap_link_broken(self):
        for query in ("", "?f=", "?f=-abc", "?f=a%20b", "?f=a&f=b", "?f=" + "a" * 33, "?c=ABC234"):
            with self.subTest(query=query):
                page, _ = self.assert_incomplete("falle", query)
                self.assertIn("hidden", page.by_id["ll-valid"])

    def test_copy_button_copies_the_clean_code(self):
        self.load("/einladung/?c=abc-234")
        state = self.browser.evaluate("""(async () => {
            let copied = null;
            Object.defineProperty(navigator, 'clipboard', { configurable: true,
              value: { writeText: (text) => { copied = text; return Promise.resolve(); } } });
            document.getElementById('ll-copy').click();
            await new Promise((done) => setTimeout(done, 50));
            return [copied, document.getElementById('ll-copy').textContent,
                    document.getElementById('ll-copy-status').textContent];
        })()""")
        self.assertEqual(["ABC234", "Kopiert", "Code kopiert"], state)

    def test_copy_without_clipboard_marks_the_code(self):
        self.load("/familie/?c=XYZ789")
        state = self.browser.evaluate("""(async () => {
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
            document.execCommand = () => false;
            document.getElementById('ll-copy').click();
            return [String(getSelection()), document.getElementById('ll-copy-status').textContent];
        })()""")
        self.assertEqual(["XYZ789", "Code ist markiert. Bitte von Hand kopieren."], state)

    def test_without_javascript_the_page_still_explains(self):
        self.browser.send("Emulation.setScriptExecutionDisabled", value=True)
        try:
            for name in PAGES:
                with self.subTest(page=name):
                    self.browser.open(f"{self.base}/{name}/?c=ABC234&f=m78-01")
                    text = self.browser.evaluate("document.body.innerText")
                    self.assertIn("Lyn im App Store laden", text)
                    self.assertIn("So geht es in der App", text)
                    self.assertNotIn("In Lyn öffnen", text)
                    self.assertNotIn("Link unvollständig", text)
                    self.assertNotIn("Code kopieren", text)
                    self.assertEqual(name != "falle", "hinter „c=“" in text)
        finally:
            self.browser.send("Emulation.setScriptExecutionDisabled", value=False)

    def test_no_script_error_no_foreign_file_no_sideways_scrolling(self):
        self.browser.send("Runtime.enable")
        self.browser.send("Emulation.setDeviceMetricsOverride", width=320, height=568,
                          deviceScaleFactor=1, mobile=True)
        self.addCleanup(self.browser.send, "Emulation.clearDeviceMetricsOverride")
        for name in PAGES:
            with self.subTest(page=name):
                self.browser.open(f"{self.base}/{name}/?c=ABC234&f=m78-01")
                loaded = self.browser.evaluate(
                    "performance.getEntriesByType('resource').map((e) => e.name)")
                self.assertTrue(loaded)
                self.assertEqual([], [u for u in loaded if not u.startswith(self.base)])
                self.assertLessEqual(self.browser.evaluate(
                    "document.documentElement.scrollWidth - innerWidth"), 0)
                button = self.browser.evaluate(
                    "document.getElementById('ll-open').getBoundingClientRect().bottom")
                self.assertLessEqual(button, 568, "Hauptknopf erst nach dem Scrollen")
                self.assertNotIn("Runtime.exceptionThrown", self.browser._events)


if __name__ == "__main__":
    unittest.main()
