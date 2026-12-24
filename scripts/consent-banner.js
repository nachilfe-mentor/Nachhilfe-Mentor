/**
 * Cookie-Hinweis für beide Statistiken: Google Analytics (GA4, G-EJGS7V6113)
 * und PostHog (scripts/posthog-tracking.js).
 * DSGVO/TDDDG: beide werden erst NACH aktiver Einwilligung geladen.
 * Widerruf jederzeit über den 🍪-Button unten links.
 */
(function () {
  'use strict';

  var GA_ID = 'G-EJGS7V6113';
  // Neuer Schlüssel: Eine Wahl unter dem alten Schlüssel 'nm-ga-consent' galt nur
  // für Google Analytics und zählt für PostHog nicht. Deshalb neu fragen.
  var STORAGE_KEY = 'nm-stats-consent'; // 'granted' | 'denied'
  var OLD_STORAGE_KEY = 'nm-ga-consent';

  var LANG = (document.documentElement.lang || 'de').slice(0, 2);
  var TEXTS = {
    de: {
      title: 'Statistik erlauben?',
      body: 'Wir möchten mit Google Analytics und PostHog verstehen, wie unsere Website genutzt wird. Wir laden beide nur, wenn Sie „Akzeptieren“ wählen. Google Analytics setzt dann Cookies und überträgt Daten, auch Ihre IP-Adresse, an Google, auch in die USA. PostHog (Server in der EU) arbeitet ohne Cookies. Das ist freiwillig, die Website funktioniert auch ohne. Details in der ',
      policy: 'Datenschutzerklärung',
      policyUrl: '/datenschutzerklaerung.html',
      accept: 'Akzeptieren',
      decline: 'Ablehnen',
      settings: 'Cookie-Einstellungen'
    },
    en: {
      title: 'Allow statistics?',
      body: 'We would like to use Google Analytics and PostHog to understand how our website is used. We load both only if you choose “Accept”. Google Analytics then sets cookies and transfers data, including your IP address, to Google, also in the USA. PostHog (servers in the EU) works without cookies. This is optional, the website works without it. Details in our ',
      policy: 'Privacy Policy',
      policyUrl: '/privacy-policy.html',
      accept: 'Accept',
      decline: 'Decline',
      settings: 'Cookie settings'
    },
    fr: {
      title: 'Autoriser les statistiques ?',
      body: 'Nous souhaitons utiliser Google Analytics et PostHog pour comprendre l’utilisation de notre site. Nous ne chargeons ces deux outils que si vous choisissez « Accepter ». Google Analytics dépose alors des cookies et transmet des données, dont votre adresse IP, à Google, également aux États-Unis. PostHog (serveurs dans l’UE) fonctionne sans cookies. C’est facultatif, le site fonctionne aussi sans. Détails dans notre ',
      policy: 'Politique de confidentialité',
      policyUrl: '/politique-de-confidentialite.html',
      accept: 'Accepter',
      decline: 'Refuser',
      settings: 'Paramètres des cookies'
    }
  };
  var T = TEXTS[LANG] || TEXTS.de;

  function loadGA() {
    if (window.__nmGaLoaded) return;
    window.__nmGaLoaded = true;
    window['ga-disable-' + GA_ID] = false;
    window.dataLayer = window.dataLayer || [];
    // Was Seiten vor dem Ja in die Warteschlange gelegt haben, wird nicht nachgeschickt.
    window.dataLayer.length = 0;
    window.gtag = window.gtag || function () { dataLayer.push(arguments); };
    gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'granted'
    });
    gtag('js', new Date());
    gtag('config', GA_ID);
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    document.head.appendChild(s);
  }

  function css() {
    if (document.getElementById('nm-consent-css')) return;
    var st = document.createElement('style');
    st.id = 'nm-consent-css';
    st.textContent =
      '#nm-consent{position:fixed;left:16px;right:16px;bottom:16px;z-index:99999;max-width:460px;margin:0 auto;' +
      'background:#0d1117;border:1px solid rgba(255,255,255,0.12);border-radius:16px;padding:20px 22px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,0.6);font-family:Inter,-apple-system,sans-serif;color:#f1f5f9;}' +
      '#nm-consent h3{margin:0 0 8px;font-size:16px;font-weight:700;font-family:"Space Grotesk",Inter,sans-serif;}' +
      '#nm-consent p{margin:0 0 16px;font-size:13.5px;line-height:1.6;color:#94a3b8;}' +
      '#nm-consent p a{color:#4facfe;text-decoration:underline;}' +
      '#nm-consent .nm-row{display:flex;gap:10px;flex-wrap:wrap;}' +
      '#nm-consent button{flex:1;min-width:120px;cursor:pointer;font-family:"Space Grotesk",Inter,sans-serif;' +
      'font-size:14px;font-weight:600;padding:11px 18px;border-radius:10px;border:1px solid transparent;}' +
      // Ablehnen ist genauso auffällig wie Annehmen.
      '#nm-consent .nm-accept,#nm-consent .nm-decline{background:#1e293b;border-color:rgba(255,255,255,0.35);color:#f1f5f9;}' +
      '#nm-cookie-chip{position:fixed;left:14px;bottom:14px;z-index:99998;background:#0d1117;' +
      'border:1px solid rgba(255,255,255,0.12);border-radius:999px;width:38px;height:38px;font-size:17px;' +
      'cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,0.45);line-height:1;}' +
      '@media print{#nm-consent,#nm-cookie-chip{display:none!important;}}';
    document.head.appendChild(st);
  }

  function removeBanner() {
    var b = document.getElementById('nm-consent');
    if (b) b.remove();
  }

  function showChip() {
    if (document.getElementById('nm-cookie-chip')) return;
    var c = document.createElement('button');
    c.id = 'nm-cookie-chip';
    c.className = 'ph-no-capture'; // Die Wahl selbst wird nicht mitgezählt.
    c.type = 'button';
    c.title = T.settings;
    c.setAttribute('aria-label', T.settings);
    c.textContent = '🍪';
    c.addEventListener('click', function () { showBanner(); });
    document.body.appendChild(c);
  }

  // posthog-tracking.js liest diese Antwort. Der Merker im Fenster gilt auch,
  // wenn der Browser localStorage sperrt.
  function announce(value) {
    window.__nmStatsConsent = value;
    window.dispatchEvent(new CustomEvent('nm-stats-consent', { detail: value }));
  }

  function deleteGaCookies() {
    var parts = location.hostname.split('.');
    var domains = [''];
    for (var i = 0; i + 1 < parts.length; i++) domains.push('; domain=.' + parts.slice(i).join('.'));
    document.cookie.split(';').forEach(function (entry) {
      var name = entry.split('=')[0].trim();
      if (name !== '_ga' && name.indexOf('_ga_') !== 0) return;
      domains.forEach(function (domain) {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + domain;
      });
    });
  }

  function decide(value) {
    var running = window.__nmGaLoaded || window.__nmPostHogStarted;
    try { localStorage.setItem(STORAGE_KEY, value); } catch (e) {}
    removeBanner();
    showChip();
    announce(value);
    if (value === 'granted') { loadGA(); return; }
    // Ablehnen und Widerruf: Google Analytics sperren und seine Cookies löschen.
    // Lief schon eines der beiden Skripte, lädt die Seite neu, ohne sie.
    window['ga-disable-' + GA_ID] = true;
    deleteGaCookies();
    if (running) location.reload();
  }

  function showBanner() {
    if (document.getElementById('nm-consent')) return;
    css();
    var b = document.createElement('div');
    b.id = 'nm-consent';
    b.className = 'ph-no-capture';
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-label', T.title);

    var h = document.createElement('h3');
    h.textContent = '🍪 ' + T.title;

    var p = document.createElement('p');
    p.appendChild(document.createTextNode(T.body));
    var a = document.createElement('a');
    a.href = T.policyUrl;
    a.textContent = T.policy;
    p.appendChild(a);
    p.appendChild(document.createTextNode('.'));

    var row = document.createElement('div');
    row.className = 'nm-row';
    var acc = document.createElement('button');
    acc.className = 'nm-accept';
    acc.type = 'button';
    acc.textContent = T.accept;
    acc.addEventListener('click', function () { decide('granted'); });
    var dec = document.createElement('button');
    dec.className = 'nm-decline';
    dec.type = 'button';
    dec.textContent = T.decline;
    dec.addEventListener('click', function () { decide('denied'); });
    row.appendChild(acc);
    row.appendChild(dec);

    b.appendChild(h);
    b.appendChild(p);
    b.appendChild(row);
    document.body.appendChild(b);
  }

  window.openCookieSettings = showBanner;

  function init() {
    var answer = null;
    try { answer = localStorage.getItem(STORAGE_KEY); } catch (e) {}
    try { localStorage.removeItem(OLD_STORAGE_KEY); } catch (e) {}
    if (answer === 'granted') { loadGA(); showChip(); return; }
    // Cookies aus einer früheren Zustimmung nur für Google Analytics.
    window['ga-disable-' + GA_ID] = true;
    deleteGaCookies();
    if (answer === 'denied') showChip();
    else showBanner();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
