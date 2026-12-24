// Ziel des QR-Codes: leitet auf dem Handy zum passenden Store weiter. Am Computer bleiben beide Knöpfe stehen.
(function () {
  var ua = navigator.userAgent;
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (!ios && !/Android/.test(ua)) return;
  var link = document.getElementById(ios ? 'app-ios' : 'app-android');
  if (!link) return;

  var start = Date.now();
  // Ist die Statistik erlaubt, wartet die Seite höchstens 1,2 Sekunden auf sie, damit der
  // Scan gezählt wird. Sonst geht es sofort weiter.
  var wanted = false;
  try { wanted = localStorage.getItem('nm-stats-consent') === 'granted'; } catch (e) {}
  var timer = setInterval(function () {
    var ready = window.posthog && window.posthog.__loaded;
    if (!ready && wanted && Date.now() - start < 1200) return;
    clearInterval(timer);
    if (ready) {
      window.posthog.capture('app_download_click', {
        store: ios ? 'app_store' : 'google_play',
        section: 'qr',
        page_path: window.location.pathname
      }, { send_instantly: true, transport: 'sendBeacon' });
    }
    // replace statt href: Die Zurück-Taste führt nicht wieder auf diese Seite.
    window.location.replace(link.href);
  }, 100);
})();
