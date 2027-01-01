/* ==========================================================================
   The Learners Group — Mobile & Desktop PWA Install Helper
   - Android Chrome / Edge / Brave: triggers native 1-tap beforeinstallprompt
   - iOS Safari: shows a simple 2-step "Share -> Add to Home Screen" guide
   - Auto-hides when already installed (standalone) or inside Android APK
   ========================================================================== */
(function () {
  'use strict';

  let deferredPrompt = null;

  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
      if (window.WBAndroid) return true;
    } catch (_) {}
    return false;
  }

  function isIosSafari() {
    try {
      const ua = window.navigator.userAgent || '';
      const isIos = /iphone|ipad|ipod/i.test(ua);
      const isWebkit = /webkit/i.test(ua);
      const isOtherBrowser = /crios|fxios|edgios|opios/i.test(ua);
      return isIos && isWebkit && !isOtherBrowser;
    } catch (_) { return false; }
  }

  function isMobileDevice() {
    try {
      return /android|iphone|ipad|ipod|mobile/i.test(window.navigator.userAgent || '');
    } catch (_) { return false; }
  }

  function canOfferInstall() {
    if (isStandalone()) return false;
    return !!deferredPrompt || isIosSafari();
  }

  const INSTALL_ICON_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><polyline points="7 10 12 15 17 10"/><path d="M5 19h14"/></svg>';

  function syncInstallButtons() {
    const show = canOfferInstall();
    document.querySelectorAll('[data-install-trigger]').forEach((btn) => {
      btn.hidden = !show;
      btn.style.display = show ? '' : 'none';
      if (show) {
        if (btn.hasAttribute('data-install-square')) {
          const shortLbl = isMobileDevice() ? 'Add to Home' : 'Install App';
          btn.innerHTML = `${INSTALL_ICON_SVG}<span>${shortLbl}</span>`;
          btn.setAttribute('aria-label', isMobileDevice() ? 'Add to Home Screen' : 'Install App');
        } else {
          btn.textContent = isMobileDevice() ? 'Add to Home Screen' : 'Install App';
        }
      }
    });
  }

  let activeIosClose = null;
  let activeIosPrevFocus = null;

  function showIosInstallGuide() {
    const savedPrevFocus = activeIosClose ? activeIosPrevFocus : document.activeElement;
    if (activeIosClose) activeIosClose(false);
    const existing = document.getElementById('wb-ios-install-backdrop');
    if (existing) existing.remove();
    activeIosPrevFocus = savedPrevFocus;

    const wrap = document.createElement('div');
    wrap.id = 'wb-ios-install-backdrop';
    wrap.className = 'theme-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Add to Home Screen guide');
    wrap.innerHTML = `
      <div class="theme-dialog" style="max-width:420px;gap:14px;">
        <div class="row-between">
          <h2 style="font-size:18px;font-weight:600;color:var(--soil);">Add to Home Screen</h2>
          <button type="button" class="btn btn--sm btn--outline-dark" id="wb-ios-close">Close</button>
        </div>
        <p style="font-size:13px;color:var(--soil-soft);line-height:1.5;">Install <strong>The Learners Group</strong> on your iPhone or iPad in 2 quick taps:</p>
        <ol style="display:flex;flex-direction:column;gap:10px;padding-left:20px;font-size:13.5px;color:var(--soil);line-height:1.5;">
          <li>Tap the <strong>Share</strong> icon (square with arrow pointing up) in Safari's toolbar.</li>
          <li>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
        </ol>
        <button type="button" class="btn btn--sm btn--soil" id="wb-ios-done" style="align-self:flex-end;">Got it</button>
      </div>`;
    const dialog = wrap.querySelector('.theme-dialog');
    const close = (restoreFocus = true) => {
      document.removeEventListener('keydown', onKey);
      wrap.remove();
      const prev = activeIosPrevFocus;
      activeIosClose = null;
      if (restoreFocus) {
        activeIosPrevFocus = null;
        if (prev && document.contains(prev) && typeof prev.focus === 'function') {
          try { prev.focus(); } catch (_) {}
        }
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { close(true); return; }
      if (ev.key === 'Tab' && dialog) {
        const focusable = Array.from(dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter((el) => el.offsetParent !== null);
        if (!focusable.length) { ev.preventDefault(); return; }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (ev.shiftKey) {
          if (document.activeElement === first || !dialog.contains(document.activeElement)) {
            ev.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
          ev.preventDefault();
          first.focus();
        }
      }
    };
    activeIosClose = close;
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) close(true); });
    wrap.querySelector('#wb-ios-close').onclick = () => close(true);
    wrap.querySelector('#wb-ios-done').onclick = () => close(true);
    document.body.appendChild(wrap);
    const doneBtn = wrap.querySelector('#wb-ios-done');
    if (doneBtn && typeof doneBtn.focus === 'function') doneBtn.focus();
  }

  async function triggerInstall() {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
      } catch (_) {}
      deferredPrompt = null;
      syncInstallButtons();
      return;
    }
    if (isIosSafari()) {
      showIosInstallGuide();
    }
  }

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    deferredPrompt = ev;
    syncInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    syncInstallButtons();
  });

  document.addEventListener('click', (ev) => {
    const trig = ev.target && ev.target.closest ? ev.target.closest('[data-install-trigger]') : null;
    if (trig) {
      ev.preventDefault();
      triggerInstall();
    }
  });

  window.WBPWA = { canOfferInstall, syncInstallButtons, triggerInstall, isStandalone };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncInstallButtons);
  } else {
    syncInstallButtons();
  }
})();
