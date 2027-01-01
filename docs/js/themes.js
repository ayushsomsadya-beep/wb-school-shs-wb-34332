/* ==========================================================================
   The Learners Group — Shared Theme Engine (Violet & Lime Default + 20 Presets)
   Saved ONLY as theme ID in localStorage (zero tokens / zero school data / zero tracking).
   ========================================================================== */
(function () {
  'use strict';

  const STORAGE_KEY = 'wbs_theme';
  const THEMES = [
    { id: 'loam',              name: 'Loam o03',              cat: 'Dark Mode & High-Tech',          mode: 'dark',  meta: 'Original Loam palette',   swatches: ['#1E2A27', '#2C382F', '#EEEBE4', '#D4E07D'], bar: '#1E2A27' },

    { id: 'oxford-navy',       name: 'Oxford Navy & Sky',     cat: 'Classic Academic & Trustworthy', mode: 'light', meta: 'ERP & records',           swatches: ['#1E3A8A', '#0EA5E9', '#F8FAFC', '#FFFFFF'], bar: '#1E3A8A' },
    { id: 'slate-emerald',     name: 'Slate & Emerald',       cat: 'Classic Academic & Trustworthy', mode: 'light', meta: 'Attendance & tracking',   swatches: ['#0F172A', '#10B981', '#F1F5F9', '#FFFFFF'], bar: '#0F172A' },
    { id: 'royal-cobalt',      name: 'Royal Cobalt & Amber',  cat: 'Classic Academic & Trustworthy', mode: 'light', meta: 'Alerts & timetables',     swatches: ['#2563EB', '#F59E0B', '#F9FAFB', '#FFFFFF'], bar: '#1D4ED8' },
    { id: 'cambridge-teal',    name: 'Cambridge Teal',        cat: 'Classic Academic & Trustworthy', mode: 'light', meta: 'Parent-teacher comms',    swatches: ['#0F766E', '#2DD4BF', '#F0FDFA', '#FFFFFF'], bar: '#0F766E' },
    { id: 'ivy-forest',        name: 'Ivy League Forest',     cat: 'Classic Academic & Trustworthy', mode: 'light', meta: 'Traditional K-12',        swatches: ['#14532D', '#D97706', '#FAF9F6', '#FFFFFF'], bar: '#14532D' },

    { id: 'indigo-coral',      name: 'Electric Indigo & Coral', cat: 'Modern & Energetic',           mode: 'light', meta: 'Homework & feeds',        swatches: ['#4F46E5', '#F43F5E', '#F8FAFC', '#FFFFFF'], bar: '#3730A3' },
    { id: 'mint-sun',          name: 'Mint & Sun',            cat: 'Modern & Energetic',             mode: 'light', meta: 'Energetic student view',  swatches: ['#16A34A', '#FACC15', '#F7FEE7', '#FFFFFF'], bar: '#15803D' },
    { id: 'blurple-tangerine', name: 'Blurple & Tangerine',   cat: 'Modern & Energetic',             mode: 'light', meta: 'K-8 interactive',         swatches: ['#6366F1', '#FB923C', '#F5F3FF', '#FFFFFF'], bar: '#4338CA' },
    { id: 'cyan-magenta',      name: 'Cyan & Magenta Pop',    cat: 'Modern & Energetic',             mode: 'light', meta: 'High school hub',         swatches: ['#06B6D4', '#EC4899', '#ECFEFF', '#FFFFFF'], bar: '#0E7490' },
    { id: 'violet-lime',       name: 'Violet & Lime',         cat: 'Default',                        mode: 'light', meta: 'Default · Skill & coding portal', swatches: ['#7C3AED', '#84CC16', '#FAF5FF', '#FFFFFF'], bar: '#5B21B6' },

    { id: 'notion-paper',      name: 'Notion Paper & Charcoal', cat: 'Warm, Calm & Minimalist',      mode: 'light', meta: 'Digital notebook',        swatches: ['#18181B', '#E11D48', '#FBF9F5', '#FFFFFF'], bar: '#18181B' },
    { id: 'terracotta-sage',   name: 'Terracotta & Sage',     cat: 'Warm, Calm & Minimalist',        mode: 'light', meta: 'Calm holistic school',    swatches: ['#C2410C', '#4D7C0F', '#FFFBEB', '#FFFFFF'], bar: '#9A3412' },
    { id: 'lavender-plum',     name: 'Soft Lavender & Plum',  cat: 'Warm, Calm & Minimalist',        mode: 'light', meta: 'Counseling & wellness',   swatches: ['#6D28D9', '#C084FC', '#F5F3FF', '#FFFFFF'], bar: '#6D28D9' },
    { id: 'nordic-ice',        name: 'Nordic Ice & Blue',     cat: 'Warm, Calm & Minimalist',        mode: 'light', meta: 'Minimalist SaaS',         swatches: ['#0284C7', '#38BDF8', '#F0F9FF', '#FFFFFF'], bar: '#075985' },
    { id: 'sandstone-espresso',name: 'Sandstone & Espresso',  cat: 'Warm, Calm & Minimalist',        mode: 'light', meta: 'Warm academic reading',   swatches: ['#451A03', '#D97706', '#FDF8F6', '#FFFFFF'], bar: '#451A03' },

    { id: 'obsidian-cyan',     name: 'Obsidian & Neon Cyan',  cat: 'Dark Mode & High-Tech',          mode: 'dark',  meta: 'STEM & coding',           swatches: ['#22D3EE', '#818CF8', '#090D16', '#111827'], bar: '#090D16' },
    { id: 'midnight-gold',     name: 'Midnight Purple & Gold',cat: 'Dark Mode & High-Tech',          mode: 'dark',  meta: 'Achievement & rewards',   swatches: ['#A855F7', '#FBBF24', '#0F0A1F', '#1E1633'], bar: '#0F0A1F' },
    { id: 'graphite-matrix',   name: 'Graphite & Matrix Green', cat: 'Dark Mode & High-Tech',        mode: 'dark',  meta: 'Developer LMS & exams',   swatches: ['#4ADE80', '#2DD4BF', '#121212', '#1E1E1E'], bar: '#121212' },
    { id: 'deep-space-sunset', name: 'Deep Space & Sunset',   cat: 'Dark Mode & High-Tech',          mode: 'dark',  meta: 'Media & lectures',        swatches: ['#F97316', '#F43F5E', '#0B0F19', '#161E31'], bar: '#0B0F19' },
    { id: 'carbon-blue',       name: 'Carbon & Electric Blue',cat: 'Dark Mode & High-Tech',          mode: 'dark',  meta: 'Unified dark mode',       swatches: ['#3B82F6', '#60A5FA', '#0A0A0A', '#171717'], bar: '#0A0A0A' },
  ];

  const BY_ID = Object.fromEntries(THEMES.map((t) => [t.id, t]));
  const CATEGORIES = [
    'Default',
    'Classic Academic & Trustworthy',
    'Modern & Energetic',
    'Warm, Calm & Minimalist',
    'Dark Mode & High-Tech',
  ];

  function getThemeId() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && BY_ID[saved]) {
        try { sessionStorage.removeItem(STORAGE_KEY); } catch (_) {}
        return saved;
      }
    } catch (_) {}
    try {
      const legacy = sessionStorage.getItem(STORAGE_KEY);
      if (legacy && BY_ID[legacy]) {
        try { localStorage.setItem(STORAGE_KEY, legacy); } catch (_) {}
        try { sessionStorage.removeItem(STORAGE_KEY); } catch (_) {}
        return legacy;
      }
      if (legacy !== null) {
        try { sessionStorage.removeItem(STORAGE_KEY); } catch (_) {}
      }
    } catch (_) {}
    return 'violet-lime';
  }

  function applyTheme(id, persist = true) {
    const t = BY_ID[id] || BY_ID['violet-lime'];
    const root = document.documentElement;
    if (t.id === 'loam') {
      root.removeAttribute('data-theme');
      root.setAttribute('data-theme-mode', 'dark');
    } else {
      root.setAttribute('data-theme', t.id);
      root.setAttribute('data-theme-mode', t.mode);
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t.bar);
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, t.id); } catch (_) {}
      try { sessionStorage.removeItem(STORAGE_KEY); } catch (_) {}
    }
    syncTriggerButtons(t);
    try { window.dispatchEvent(new CustomEvent('wbthemechange', { detail: t })); } catch (_) {}
    return t;
  }

  function dotsHtml(t) {
    return `<span class="btn--theme-dots" aria-hidden="true">${t.swatches.slice(0, 3).map((c) => `<i style="background:${c};"></i>`).join('')}</span>`;
  }

  function syncTriggerButtons(t) {
    const active = t || BY_ID[getThemeId()] || BY_ID['violet-lime'];
    document.querySelectorAll('[data-theme-trigger]').forEach((btn) => {
      btn.innerHTML = `${dotsHtml(active)}<span>Theme</span>`;
      btn.title = `Theme: ${active.name} (click to switch)`;
    });
  }

  let activePickerClose = null;
  let activePickerPrevFocus = null;

  function focusableEls(container) {
    return Array.from(container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.offsetParent !== null);
  }

  function openThemePicker() {
    const savedPrevFocus = activePickerClose ? activePickerPrevFocus : document.activeElement;
    if (activePickerClose) activePickerClose(false);
    const existing = document.getElementById('wb-theme-backdrop');
    if (existing) existing.remove();
    activePickerPrevFocus = savedPrevFocus;

    const activeId = getThemeId();
    const wrap = document.createElement('div');
    wrap.id = 'wb-theme-backdrop';
    wrap.className = 'theme-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Choose theme');

    const sections = CATEGORIES.map((cat) => {
      const list = THEMES.filter((t) => t.cat === cat);
      return `
        <section>
          <div class="theme-cat-title">${cat}</div>
          <div class="theme-grid">
            ${list.map((t) => `
              <button type="button" class="theme-card ${t.id === activeId ? 'is-active' : ''}" data-pick-theme="${t.id}">
                <div class="theme-swatches">${t.swatches.map((c) => `<span style="background:${c};"></span>`).join('')}</div>
                <div>
                  <div class="theme-card-name">${t.name}${t.id === activeId ? ' · Active' : ''}</div>
                  <div class="theme-card-meta">${t.mode === 'dark' ? 'Dark' : 'Light'} · ${t.meta}</div>
                </div>
              </button>`).join('')}
          </div>
        </section>`;
    }).join('');

    wrap.innerHTML = `
      <div class="theme-dialog">
        <div class="row-between" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h2 style="font-size:20px;font-weight:600;color:var(--soil);">Workspace Themes</h2>
            <p style="font-size:12.5px;color:var(--soil-soft);">Default Violet &amp; Lime + 20 sharp palettes. Saved locally on this device (theme name only — zero school data).</p>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn--sm btn--outline-dark" id="wb-theme-reset">Reset Default</button>
            <button type="button" class="btn btn--sm btn--soil" id="wb-theme-close">Done</button>
          </div>
        </div>
        ${sections}
      </div>`;

    const dialog = wrap.querySelector('.theme-dialog');
    const close = (restoreFocus = true) => {
      document.removeEventListener('keydown', onKey);
      wrap.remove();
      const prev = activePickerPrevFocus;
      activePickerClose = null;
      if (restoreFocus) {
        activePickerPrevFocus = null;
        if (prev && document.contains(prev) && typeof prev.focus === 'function') {
          try { prev.focus(); } catch (_) {}
        }
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { close(true); return; }
      if (ev.key === 'Tab' && dialog) {
        const list = focusableEls(dialog);
        if (!list.length) { ev.preventDefault(); return; }
        const first = list[0];
        const last = list[list.length - 1];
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
    activePickerClose = close;
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) close(true); });
    wrap.querySelector('#wb-theme-close').onclick = () => close(true);
    wrap.querySelector('#wb-theme-reset').onclick = () => {
      applyTheme('violet-lime');
      openThemePicker();
    };
    wrap.querySelectorAll('[data-pick-theme]').forEach((btn) => {
      btn.onclick = () => {
        applyTheme(btn.dataset.pickTheme);
        wrap.querySelectorAll('.theme-card').forEach((c) => {
          const isNow = c.dataset.pickTheme === btn.dataset.pickTheme;
          c.classList.toggle('is-active', isNow);
          const nm = c.querySelector('.theme-card-name');
          const info = BY_ID[c.dataset.pickTheme];
          if (nm && info) nm.textContent = `${info.name}${isNow ? ' · Active' : ''}`;
        });
      };
    });
    document.body.appendChild(wrap);
    const initial = wrap.querySelector('.theme-card.is-active') || wrap.querySelector('#wb-theme-close');
    if (initial && typeof initial.focus === 'function') initial.focus();
  }

  // Global delegation so dynamically rendered topbars / login screens always work
  document.addEventListener('click', (ev) => {
    const trig = ev.target && ev.target.closest ? ev.target.closest('[data-theme-trigger]') : null;
    if (trig) {
      ev.preventDefault();
      openThemePicker();
    }
  });

  // Expose minimal API & apply immediately before paint
  window.WBThemes = { list: THEMES, getThemeId, applyTheme, openThemePicker, syncTriggerButtons };
  applyTheme(getThemeId(), false);
})();
