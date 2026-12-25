/* ==========================================================================
   WB School AI Manager — Frontend Application (English Only · Loam o03)
   Zero secrets stored here. All school data lives on Google Drive via Colab.
   ========================================================================== */
(function () {
  'use strict';

  const DEFAULT_BRIDGE = (window.WB_SCHOOL_CONFIG && window.WB_SCHOOL_CONFIG.BRIDGE_URL) || '';
  const POLL_WAKING_MS = (window.WB_SCHOOL_CONFIG && window.WB_SCHOOL_CONFIG.POLL_WAKING_MS) || 3500;
  const POLL_IDLE_MS = (window.WB_SCHOOL_CONFIG && window.WB_SCHOOL_CONFIG.POLL_IDLE_MS) || 12000;

  const DEFAULT_POSTS_PREVIEW = [
    { name: 'HM', is_head: true },
    { name: 'TIC', is_head: true },
    { name: 'Assistant Teacher', is_head: false },
    { name: 'Para-Teacher', is_head: false },
    { name: 'Exam Secretary', is_head: false },
    { name: 'MDM In-Charge', is_head: false },
    { name: 'Clerk', is_head: false },
  ];

  const ALL_SUBJECTS = [
    'Bengali', 'English', 'Mathematics', 'Physical Science', 'Life Science',
    'History', 'Geography', 'Computer', 'Sanskrit', 'Physical Education', 'Work Education',
  ];

  const state = {
    bridgeUrl: (localStorage.getItem('wbs_bridge_url') || DEFAULT_BRIDGE).replace(/\/+$/, ''),
    token: sessionStorage.getItem('wbs_token') || '',
    user: null,
    school: null,
    setupRequired: null,   // true | false | null (unknown when offline)
    brain: {
      status: 'offline',
      stage: 'Checking server status...',
      progress_pct: 0,
      eta_seconds: null,
      model_name: 'qwen2.5:7b',
      drive_connected: false,
      colab_reachable: false,
      available_cloud_engines: { gemini: false, groq: false },
    },
    aiEngine: localStorage.getItem('wbs_ai_engine') || 'colab',
    activeView: 'overview',
    opsTab: 'routine',
    posts: [],
    teachers: [],
    classes: [],
    pdfs: [],
    auditLogs: [],
    auditFilter: '',
    stats: { teachers: 0, photos: 0, classes: 0, students: 0, routines: 0, exams: 0, pdfs: 0 },
    chatMessages: [],
    toolTrace: [],
    sessionPdfs: [],
    pollTimer: null,
    showBridgeEdit: false,
    wizardPosts: [],
  };

  // ==========================================================================
  // HELPERS (Strict XSS escaping + formatting)
  // ==========================================================================
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const ARROW_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

  function splitCta(label, variant = 'chartreuse', attrs = '') {
    return `<button class="split-cta" data-variant="${variant}" ${attrs}><span class="split-cta__label">${esc(label)}</span><span class="split-cta__circle" aria-hidden="true">${ARROW_SVG}</span></button>`;
  }

  function formatEta(sec) {
    if (sec == null || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `~${m}m ${s}s left` : `~${s}s left`;
  }

  function toast(msg, kind) {
    const host = document.getElementById('toast-host');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' toast--err' : kind === 'ok' ? ' toast--ok' : '');
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(`${state.bridgeUrl}${path}`, Object.assign({}, options, { headers }));
    let data = null;
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await resp.json();
    } else {
      data = await resp.text();
    }
    if (!resp.ok) {
      const detail = (data && (data.detail || data.error)) || `Request failed (${resp.status})`;
      const err = new Error(detail);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function downloadPdf(filename) {
    try {
      const resp = await fetch(`${state.bridgeUrl}/api/pdfs/download/${encodeURIComponent(filename)}`, {
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      });
      if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(`Downloaded ${filename}`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function isHeadAdmin() {
    return !!(state.user && state.user.is_admin);
  }

  // ==========================================================================
  // LIVE COLAB BRAIN STATUS POLLING (% AWAKENED + ETA)
  // ==========================================================================
  function wakeBarHtml() {
    const b = state.brain;
    const cls = b.status === 'ready' ? 'is-ready' : b.status === 'waking' ? 'is-waking' : '';
    const dotCls = b.status === 'ready' ? 'dot--ready' : b.status === 'waking' ? 'dot--waking' : 'dot--offline';
    const eta = formatEta(b.eta_seconds);
    const label = b.status === 'ready'
      ? `Brain Ready · 100%`
      : b.status === 'waking'
      ? `Waking Brain · ${b.progress_pct}%`
      : 'Brain Offline · 0%';
    return `
      <div class="wake-bar-card ${cls}">
        <div class="wake-bar-row">
          <div class="row-wrap">
            <span class="dot ${dotCls}"></span>
            <strong style="font-size:13px;letter-spacing:0.03em;text-transform:uppercase;">${esc(label)}</strong>
            ${eta ? `<span class="chip chip--terracotta tabular">${esc(eta)}</span>` : ''}
            ${b.drive_connected ? `<span class="chip chip--chartreuse">Drive Connected</span>` : ''}
          </div>
          <span class="mono" style="font-size:12px;color:var(--bone-soft);">${esc(b.model_name || 'qwen2.5:7b')}</span>
        </div>
        <div class="wake-track" role="progressbar" aria-valuenow="${b.progress_pct}" aria-valuemin="0" aria-valuemax="100">
          <div class="wake-fill" style="width:${b.progress_pct}%"></div>
        </div>
        <div style="font-size:12.5px;color:var(--bone-soft);">${esc(b.stage || '')}</div>
      </div>
    `;
  }

  async function pollBridgeStatus() {
    try {
      const resp = await fetch(`${state.bridgeUrl}/api/bridge/status`);
      if (resp.ok) {
        const prevReachable = state.brain.colab_reachable;
        state.brain = await resp.json();
        if (state.brain.colab_reachable && (!prevReachable || state.setupRequired === null)) {
          await checkSetupAndSession();
        } else {
          refreshStatusWidgetsOnly();
        }
      }
    } catch (_) {
      state.brain = Object.assign({}, state.brain, {
        status: 'offline',
        stage: 'Connecting to Render Bridge (free tier may take ~20–30s to wake)...',
        progress_pct: 0,
        eta_seconds: null,
        colab_reachable: false,
        drive_connected: false,
      });
      refreshStatusWidgetsOnly();
    }

    clearTimeout(state.pollTimer);
    const delay = state.brain.status === 'waking' ? POLL_WAKING_MS : POLL_IDLE_MS;
    state.pollTimer = setTimeout(pollBridgeStatus, delay);
  }

  function refreshStatusWidgetsOnly() {
    const slotAuth = document.getElementById('auth-wake-slot');
    if (slotAuth) slotAuth.innerHTML = wakeBarHtml();
    const slotApp = document.getElementById('app-wake-slot');
    if (slotApp) slotApp.innerHTML = wakeBarHtml();
    const topPill = document.getElementById('topbar-brain-pill');
    if (topPill) {
      const b = state.brain;
      const cls = b.status === 'ready' ? 'chip--chartreuse' : b.status === 'waking' ? 'chip--terracotta' : 'chip--oxblood';
      topPill.className = `chip ${cls}`;
      topPill.textContent = b.status === 'ready'
        ? `Brain 100%`
        : b.status === 'waking'
        ? `Waking ${b.progress_pct}%`
        : 'Brain Offline';
    }
  }

  async function checkSetupAndSession() {
    if (!state.brain.colab_reachable) {
      render();
      return;
    }
    try {
      const st = await api('/api/setup/status');
      state.setupRequired = !!st.setup_required;
      state.school = st.school || null;
      if (state.setupRequired) {
        state.token = '';
        sessionStorage.removeItem('wbs_token');
        state.user = null;
        render();
        return;
      }
      if (state.token) {
        try {
          const me = await api('/api/auth/me');
          state.user = me.user;
          await loadWorkspaceData();
        } catch (_) {
          state.token = '';
          sessionStorage.removeItem('wbs_token');
          state.user = null;
        }
      }
    } catch (_) {
      state.setupRequired = null;
    }
    render();
  }

  async function loadWorkspaceData() {
    if (!state.token || !state.brain.colab_reachable) return;
    try {
      const [ov, pRes, tRes, cRes, pdfRes] = await Promise.all([
        api('/api/dashboard/overview'),
        api('/api/posts'),
        api('/api/teachers'),
        api('/api/classes'),
        api('/api/pdfs'),
      ]);
      state.stats = ov.stats || state.stats;
      state.school = ov.school || state.school;
      state.posts = pRes.posts || [];
      state.teachers = tRes.teachers || [];
      state.classes = cRes.classes || [];
      state.pdfs = pdfRes.pdfs || [];
      if (isHeadAdmin()) {
        const aRes = await api('/api/audit-logs?limit=150');
        state.auditLogs = aRes.logs || [];
      }
    } catch (e) {
      if (e.status === 401) {
        state.token = '';
        sessionStorage.removeItem('wbs_token');
        state.user = null;
      }
    }
  }

  // ==========================================================================
  // RENDER ROOT SWITCH
  // ==========================================================================
  function render() {
    const authEl = document.getElementById('auth-screen');
    const shellEl = document.getElementById('app-shell');

    if (state.user && state.token) {
      authEl.hidden = true;
      shellEl.hidden = false;
      renderSidebar();
      renderTopbar();
      renderMainView();
      renderFooter();
    } else {
      shellEl.hidden = true;
      authEl.hidden = false;
      if (state.brain.colab_reachable && state.setupRequired === true) {
        renderSetupWizard(authEl);
      } else {
        renderLoginScreen(authEl);
      }
    }
  }

  // ==========================================================================
  // SCREEN A: LOGIN SCREEN (With Live Wake-Up Progress & Cloud AI Fallback)
  // ==========================================================================
  function renderLoginScreen(container) {
    const cloud = state.brain.available_cloud_engines || {};
    const hasCloud = !!(cloud.gemini || cloud.groq);
    container.innerHTML = `
      <div class="auth-box stack-md">
        <div class="row-between">
          <div class="brand-wordmark">wb school ai</div>
          <span class="chip chip--lilac">Private Portal</span>
        </div>

        <div id="auth-wake-slot">${wakeBarHtml()}</div>

        <div class="surface surface-moss stack-md">
          <div>
            <h1 style="font-size:24px;font-weight:600;color:var(--paper);">Sign in to School Workspace</h1>
            <p style="font-size:13.5px;color:var(--bone-soft);margin-top:4px;">
              Accounts are created by your Headmaster (HM) or Teacher-in-Charge (TIC). No public sign-up.
            </p>
          </div>
          <div id="login-err" class="notice-box" hidden></div>
          <form id="login-form" class="stack-sm">
            <div class="field">
              <label for="login-user">Username / Phone</label>
              <input id="login-user" class="input" required autocomplete="username" placeholder="e.g., hm_admin or 9830011201" />
            </div>
            <div class="field">
              <label for="login-pass">Password</label>
              <input id="login-pass" class="input" type="password" required autocomplete="current-password" placeholder="Enter password" />
            </div>
            ${splitCta(
              state.brain.colab_reachable ? 'Sign In' : 'Waiting for Brain',
              'chartreuse',
              `type="submit" ${state.brain.colab_reachable ? '' : 'disabled'}`
            )}
          </form>

          ${!state.brain.colab_reachable ? `
            <div style="border-top:1px solid var(--hairline);padding-top:12px;font-size:12.5px;color:var(--bone-soft);">
              <strong>Colab is sleeping?</strong> Click <em>Run All</em> in your Google Colab notebook — this screen automatically updates with live <strong>% awakened</strong> and ETA as soon as it boots.
              ${hasCloud ? '<br><span style="color:var(--chartreuse);">Tip: Free cloud drafting keys are configured on Render.</span>' : ''}
            </div>
          ` : ''}

          <div class="row-between" style="border-top:1px solid var(--hairline);padding-top:10px;">
            <span class="meta-date" style="color:var(--bone-faint);">noindex · Drive-backed</span>
            <button type="button" id="toggle-bridge-btn" class="btn btn--sm btn--outline">Server URL</button>
          </div>
          <div id="bridge-edit-box" class="stack-xs" ${state.showBridgeEdit ? '' : 'hidden'}>
            <div class="field">
              <label for="bridge-url-input">Render Bridge URL</label>
              <input id="bridge-url-input" class="input mono" value="${esc(state.bridgeUrl)}" placeholder="https://your-bridge.onrender.com" />
            </div>
            <button type="button" id="save-bridge-btn" class="btn btn--sm btn--chartreuse">Save &amp; Reconnect</button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('toggle-bridge-btn').onclick = () => {
      state.showBridgeEdit = !state.showBridgeEdit;
      document.getElementById('bridge-edit-box').hidden = !state.showBridgeEdit;
    };
    document.getElementById('save-bridge-btn').onclick = () => {
      const val = document.getElementById('bridge-url-input').value.trim().replace(/\/+$/, '');
      if (!val.startsWith('https://') && !val.startsWith('http://localhost')) {
        toast('Bridge URL must start with https://', 'err');
        return;
      }
      state.bridgeUrl = val;
      localStorage.setItem('wbs_bridge_url', val);
      toast('Updated Bridge URL. Reconnecting...', 'ok');
      pollBridgeStatus();
    };
    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('login-err');
      errBox.hidden = true;
      const username = document.getElementById('login-user').value.trim();
      const password = document.getElementById('login-pass').value;
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        state.token = res.access_token;
        sessionStorage.setItem('wbs_token', state.token);
        state.user = res.user;
        await loadWorkspaceData();
        state.activeView = 'overview';
        toast(`Welcome, ${state.user.full_name}`, 'ok');
        render();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    };
  }

  // ==========================================================================
  // SCREEN B: FIRST-TIME SETUP WIZARD (Empty by Default · Only HM or TIC Required)
  // ==========================================================================
  function renderSetupWizard(container) {
    container.innerHTML = `
      <div class="auth-box auth-box--wide stack-md">
        <div class="row-between">
          <div class="brand-wordmark">wb school ai</div>
          <span class="chip chip--chartreuse">First-Time Setup Wizard</span>
        </div>

        <div id="auth-wake-slot">${wakeBarHtml()}</div>

        <form id="setup-form" class="surface surface-paper stack-md">
          <div>
            <h1 style="font-size:26px;font-weight:700;color:var(--soil);">Initialize Your School Workspace</h1>
            <p style="font-size:13.5px;color:var(--soil-soft);margin-top:4px;">
              Your Google Drive database starts completely empty. Create your school profile and the <strong>mandatory HM or TIC head account</strong> below.
            </p>
          </div>

          <div id="setup-err" class="notice-box" hidden></div>

          <div style="border-top:1px solid var(--soil-stroke);padding-top:14px;" class="stack-sm">
            <div class="row-between">
              <strong style="font-size:14px;text-transform:uppercase;letter-spacing:0.04em;">1. School Details</strong>
              <span class="chip chip--soil">Required</span>
            </div>
            <div class="grid-2">
              <div class="field">
                <label>School Name *</label>
                <input id="su-school-name" class="input" required placeholder="e.g., Ballygunge High School (H.S.)" />
              </div>
              <div class="field">
                <label>U-DISE Code</label>
                <input id="su-dise" class="input mono" placeholder="e.g., 19170100101" />
              </div>
            </div>
            <div class="grid-2">
              <div class="field">
                <label>Address / District</label>
                <input id="su-address" class="input" placeholder="e.g., Kolkata, West Bengal" />
              </div>
              <div class="field">
                <label>Academic Session</label>
                <input id="su-session" class="input" value="${new Date().getFullYear()}" />
              </div>
            </div>
          </div>

          <div style="border-top:1px solid var(--soil-stroke);padding-top:14px;" class="stack-sm">
            <div class="row-between">
              <strong style="font-size:14px;text-transform:uppercase;letter-spacing:0.04em;">2. Mandatory Head Post (HM or TIC)</strong>
              <span class="chip chip--terracotta">Mandatory</span>
            </div>
            <div class="grid-2">
              <div class="field">
                <label>Head Post *</label>
                <select id="su-head-post" class="select" required>
                  <option value="HM">HM — Headmaster / Headmistress</option>
                  <option value="TIC">TIC — Teacher-in-Charge</option>
                </select>
              </div>
              <div class="field">
                <label>Full Name *</label>
                <input id="su-head-name" class="input" required placeholder="e.g., Dr. Anirban Mukherjee" />
              </div>
            </div>
            <div class="grid-3">
              <div class="field">
                <label>Short Code *</label>
                <input id="su-head-code" class="input mono" required maxlength="6" placeholder="e.g., AM" />
              </div>
              <div class="field">
                <label>Login Username / Phone *</label>
                <input id="su-head-user" class="input" required placeholder="e.g., 9830011201" />
              </div>
              <div class="field">
                <label>Password (min 8 chars) *</label>
                <input id="su-head-pass" class="input" type="password" required minlength="8" placeholder="Strong password" />
              </div>
            </div>
            <div class="field">
              <label>Subjects Taught by Head (comma-separated, optional)</label>
              <input id="su-head-subjects" class="input" placeholder="e.g., Bengali, History" />
            </div>
          </div>

          <div style="border-top:1px solid var(--soil-stroke);padding-top:14px;" class="stack-sm">
            <div class="row-between">
              <strong style="font-size:14px;text-transform:uppercase;letter-spacing:0.04em;">3. Ready-to-Use School Posts</strong>
              <span class="chip chip--lilac">Optional Custom</span>
            </div>
            <div class="row-wrap">
              ${DEFAULT_POSTS_PREVIEW.map((p) => `<span class="chip ${p.is_head ? 'chip--soil' : 'chip--sand'}">${esc(p.name)}${p.is_head ? ' *' : ''}</span>`).join('')}
              ${state.wizardPosts.map((p) => `<span class="chip chip--chartreuse">${esc(p)}</span>`).join('')}
            </div>
            <div class="row-wrap">
              <input id="su-custom-post" class="input" style="max-width:260px;height:36px;" placeholder="Add custom post (e.g., Lab Assistant)" />
              <button type="button" id="su-add-post-btn" class="btn btn--sm btn--outline-dark">+ Create Custom Post</button>
            </div>
          </div>

          <div class="row-between" style="padding-top:6px;">
            <span style="font-size:12px;color:var(--soil-soft);">Only HM or TIC is mandatory. You can add teachers &amp; subjects right after sign-in.</span>
            ${splitCta('Complete Setup & Enter', 'soil', 'type="submit"')}
          </div>
        </form>
      </div>
    `;

    document.getElementById('su-add-post-btn').onclick = () => {
      const inp = document.getElementById('su-custom-post');
      const v = inp.value.trim();
      if (!v) return;
      if (!state.wizardPosts.includes(v)) state.wizardPosts.push(v);
      inp.value = '';
      renderSetupWizard(container);
    };

    document.getElementById('setup-form').onsubmit = async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('setup-err');
      errBox.hidden = true;
      const payload = {
        school_name: document.getElementById('su-school-name').value.trim(),
        dise_code: document.getElementById('su-dise').value.trim(),
        address: document.getElementById('su-address').value.trim(),
        academic_session: document.getElementById('su-session').value.trim(),
        head_post: document.getElementById('su-head-post').value,
        head_name: document.getElementById('su-head-name').value.trim(),
        head_short_code: document.getElementById('su-head-code').value.trim().toUpperCase(),
        head_username: document.getElementById('su-head-user').value.trim(),
        head_password: document.getElementById('su-head-pass').value,
        head_subjects: document.getElementById('su-head-subjects').value
          .split(',').map((s) => s.trim()).filter(Boolean),
        custom_posts: state.wizardPosts,
      };
      try {
        const res = await api('/api/setup/complete', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.token = res.access_token;
        sessionStorage.setItem('wbs_token', state.token);
        state.user = res.user;
        state.setupRequired = false;
        await loadWorkspaceData();
        toast('School setup completed! Data saved to Google Drive.', 'ok');
        render();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    };
  }

  // ==========================================================================
  // SIDEBAR, TOPBAR & FOOTER
  // ==========================================================================
  function renderSidebar() {
    const sb = document.getElementById('sidebar');
    const navItems = [
      { id: 'overview', label: 'Overview' },
      { id: 'assistant', label: 'AI Assistant' },
      { id: 'teachers', label: 'Posts & Teachers', count: state.teachers.length },
      { id: 'operations', label: 'School Operations' },
      { id: 'pdfs', label: 'PDF Archive', count: state.pdfs.length },
    ];
    // HM / TIC ONLY — completely omitted from teacher sidebar!
    if (isHeadAdmin()) {
      navItems.push({ id: 'audit', label: 'Activity History', count: state.auditLogs.length, audit: true });
    }

    const initials = (state.user.full_name || 'U').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    sb.innerHTML = `
      <div class="row-between" style="padding:0 4px;">
        <div class="brand-wordmark">wb school ai</div>
        <span class="chip chip--lilac">o03</span>
      </div>
      <div class="org-card">
        <div class="org-name">${esc((state.school && state.school.name) || 'WB School')}</div>
        <div class="org-sub">WBBSE / WBCHSE${state.school && state.school.dise_code ? ' · ' + esc(state.school.dise_code) : ''}</div>
      </div>
      <div class="rail-label">Workspace</div>
      <nav class="sidebar-nav">
        ${navItems.map((it) => `
          <button type="button" class="rail-link ${it.audit ? 'rail-link--audit' : ''} ${state.activeView === it.id ? 'is-active' : ''}" data-nav="${it.id}">
            <span>${esc(it.label)}</span>
            ${typeof it.count === 'number' ? `<span class="tabular" style="font-size:12px;opacity:0.75;">${it.count}</span>` : ''}
          </button>
        `).join('')}
      </nav>
      <div class="sidebar-divider"></div>
      <div class="operator-box">
        <div class="avatar">${esc(initials)}</div>
        <div style="min-width:0;flex:1;">
          <div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.user.full_name)}</div>
          <div style="font-size:11px;color:var(--bone-faint);">${esc(state.user.post_name)}${isHeadAdmin() ? ' · Admin' : ''}</div>
        </div>
      </div>
      <button type="button" id="logout-btn" class="btn btn--sm btn--oxblood" style="width:100%;">Sign Out</button>
    `;

    sb.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.onclick = async () => {
        state.activeView = btn.dataset.nav;
        document.getElementById('app-shell').classList.remove('is-mobile-open');
        await loadWorkspaceData();
        render();
      };
    });
    document.getElementById('logout-btn').onclick = async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
      state.token = '';
      state.user = null;
      sessionStorage.removeItem('wbs_token');
      render();
    };
  }

  function renderTopbar() {
    const labels = {
      overview: 'Overview',
      assistant: 'AI Assistant',
      teachers: 'Posts & Teachers',
      operations: 'School Operations',
      pdfs: 'PDF Archive',
      audit: 'Activity History (HM/TIC)',
    };
    const b = state.brain;
    const pillCls = b.status === 'ready' ? 'chip--chartreuse' : b.status === 'waking' ? 'chip--terracotta' : 'chip--oxblood';
    const pillTxt = b.status === 'ready' ? 'Brain 100%' : b.status === 'waking' ? `Waking ${b.progress_pct}%` : 'Brain Offline';
    const today = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

    document.getElementById('topbar').innerHTML = `
      <div class="topbar-left">
        <button type="button" id="mobile-menu-btn" class="btn btn--sm btn--outline-dark mobile-menu-btn">Menu</button>
        <span class="breadcrumb-org" style="font-size:13.5px;color:var(--soil-soft);">${esc((state.school && state.school.name) || 'WB School')}</span>
        <span style="color:var(--soil-stroke);">/</span>
        <strong style="font-size:15px;color:var(--soil);white-space:nowrap;">${esc(labels[state.activeView] || '')}</strong>
      </div>
      <div class="topbar-right">
        <span class="meta-date" style="color:var(--soil-soft);">${esc(today)}</span>
        <span id="topbar-brain-pill" class="chip ${pillCls}">${esc(pillTxt)}</span>
      </div>
    `;
    document.getElementById('mobile-menu-btn').onclick = () => {
      document.getElementById('app-shell').classList.add('is-mobile-open');
    };
    document.getElementById('sidebar-scrim').onclick = () => {
      document.getElementById('app-shell').classList.remove('is-mobile-open');
    };
  }

  function renderFooter() {
    document.getElementById('sub-footer').innerHTML = `
      <span>${esc((state.school && state.school.name) || 'WB School AI Manager')} · Google Drive Persistent Storage</span>
      <span class="mono" style="font-size:11px;">noindex · RBAC · Loam o03</span>
    `;
  }

  // ==========================================================================
  // MAIN VIEWS
  // ==========================================================================
  function renderMainView() {
    const main = document.getElementById('app-main');
    if (state.activeView === 'overview') return renderOverview(main);
    if (state.activeView === 'assistant') return renderAssistant(main);
    if (state.activeView === 'teachers') return renderTeachers(main);
    if (state.activeView === 'operations') return renderOperations(main);
    if (state.activeView === 'pdfs') return renderPdfs(main);
    if (state.activeView === 'audit' && isHeadAdmin()) return renderAudit(main);
    renderOverview(main);
  }

  function renderOverview(main) {
    const s = state.stats;
    const cloud = state.brain.available_cloud_engines || {};
    main.innerHTML = `
      <div id="app-wake-slot">${wakeBarHtml()}</div>

      <div class="grid-4">
        <div class="surface surface-moss stack-xs">
          <div class="row-between"><span class="caps">Teachers</span><span class="ordinal">01</span></div>
          <div class="kpi-val">${s.teachers}</div>
          <span class="chip chip--chartreuse">${s.photos}/${s.teachers} photos</span>
        </div>
        <div class="surface surface-paper stack-xs">
          <div class="row-between"><span class="caps">Students</span><span class="ordinal">02</span></div>
          <div class="kpi-val">${s.students}</div>
          <span class="chip chip--soil">${s.classes} classes</span>
        </div>
        <div class="surface surface-moss stack-xs">
          <div class="row-between"><span class="caps">Routine &amp; Exams</span><span class="ordinal">03</span></div>
          <div class="kpi-val">${s.routines}</div>
          <span class="chip chip--lilac">${s.exams} exam papers</span>
        </div>
        <div class="surface surface-terracotta stack-xs">
          <div class="row-between"><span class="caps">Saved PDFs</span><span class="ordinal">04</span></div>
          <div class="kpi-val">${s.pdfs}</div>
          <span class="chip chip--soil">On Google Drive</span>
        </div>
      </div>

      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div>
            <h2 style="font-size:19px;font-weight:600;">AI Engine Selection</h2>
            <p style="font-size:13px;color:var(--bone-soft);">Use private local <strong>qwen2.5:7b</strong> on Colab T4, or switch to free cloud Gemini / Groq API anytime.</p>
          </div>
          <div class="row-wrap">
            <button class="btn btn--sm ${state.aiEngine === 'colab' ? 'btn--chartreuse' : 'btn--outline'}" data-eng="colab">Colab qwen2.5:7b</button>
            <button class="btn btn--sm ${state.aiEngine === 'gemini' ? 'btn--chartreuse' : 'btn--outline'}" data-eng="gemini" ${cloud.gemini ? '' : 'title="Add GEMINI_API_KEY in Render env"'}>Gemini Flash${cloud.gemini ? '' : ' (No Key)'}</button>
            <button class="btn btn--sm ${state.aiEngine === 'groq' ? 'btn--chartreuse' : 'btn--outline'}" data-eng="groq" ${cloud.groq ? '' : 'title="Add GROQ_API_KEY in Render env"'}>Groq${cloud.groq ? '' : ' (No Key)'}</button>
          </div>
        </div>
      </div>

      <div class="grid-3">
        <button class="tile" data-go="assistant">
          <div class="row-between" style="width:100%;"><span class="tile-title">AI School Assistant</span><span class="tile-arrow">${ARROW_SVG}</span></div>
          <span class="tile-sub">Zero-hallucination chat for routines, proxies, MDM, marks, and Bengali/English PDFs.</span>
        </button>
        <button class="tile" data-go="teachers">
          <div class="row-between" style="width:100%;"><span class="tile-title">Posts &amp; Teachers</span><span class="tile-arrow">${ARROW_SVG}</span></div>
          <span class="tile-sub">Manage HM/TIC, default &amp; custom posts, subjects beside every teacher, and personal logins.</span>
        </button>
        <button class="tile" data-go="operations">
          <div class="row-between" style="width:100%;"><span class="tile-title">School Operations</span><span class="tile-arrow">${ARROW_SVG}</span></div>
          <span class="tile-sub">Direct forms for OR-Tools routine, attendance, proxies, exams, MDM, and notices.</span>
        </button>
      </div>
    `;

    main.querySelectorAll('[data-eng]').forEach((b) => {
      b.onclick = () => {
        state.aiEngine = b.dataset.eng;
        localStorage.setItem('wbs_ai_engine', state.aiEngine);
        toast(`AI engine switched to ${state.aiEngine}`, 'ok');
        renderOverview(main);
      };
    });
    main.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => { state.activeView = b.dataset.go; render(); };
    });
  }

  function renderAssistant(main) {
    main.innerHTML = `
      <div class="split-chat">
        <div class="surface surface-moss stack-sm">
          <div class="row-between">
            <div>
              <h2 style="font-size:20px;font-weight:600;">AI School Assistant</h2>
              <p style="font-size:12.5px;color:var(--bone-soft);">Active engine: <strong class="mono">${esc(state.aiEngine)}</strong></p>
            </div>
            <div class="row-wrap">
              <select id="chat-engine-sel" class="select" style="height:34px;width:auto;font-size:12px;">
                <option value="colab" ${state.aiEngine === 'colab' ? 'selected' : ''}>Colab qwen2.5:7b</option>
                <option value="gemini" ${state.aiEngine === 'gemini' ? 'selected' : ''}>Gemini Flash</option>
                <option value="groq" ${state.aiEngine === 'groq' ? 'selected' : ''}>Groq</option>
              </select>
              <button type="button" id="chat-clear-btn" class="btn btn--sm btn--oxblood">Clear</button>
            </div>
          </div>

          <div id="chat-log" class="chat-log">
            ${state.chatMessages.length === 0
              ? '<div class="msg msg--sys">Ask for routines, attendance reports, proxy teachers, MDM logs, or printable English/Bengali notice PDFs.</div>'
              : state.chatMessages.map((m) => `<div class="msg ${m.role === 'user' ? 'msg--user' : 'msg--bot'}">${esc(m.content)}</div>`).join('')
            }
          </div>

          <form id="chat-form" class="row-wrap" style="flex-wrap:nowrap;">
            <input id="chat-input" class="input" placeholder="Ask anything about your school..." required />
            ${splitCta('Send', 'chartreuse', 'type="submit" id="chat-send-btn"')}
          </form>

          <div class="row-wrap">
            <button type="button" class="btn btn--sm btn--outline" data-q="List all teachers and their subjects.">List teachers</button>
            <button type="button" class="btn btn--sm btn--outline" data-q="Generate a clash-free master routine for all classes.">Generate routine</button>
            <button type="button" class="btn btn--sm btn--outline" data-q="Get this month's Mid-Day Meal summary.">MDM summary</button>
          </div>
        </div>

        <div class="stack-md">
          <div class="surface surface-sand stack-sm">
            <div class="row-between">
              <strong>Tool Execution Trace</strong>
              <span class="chip chip--soil">Verified</span>
            </div>
            ${state.toolTrace.length === 0
              ? '<p style="font-size:12.5px;color:var(--soil-soft);">Tool calls and SQLite/OR-Tools logs appear here.</p>'
              : state.toolTrace.map((t) => `
                  <div class="trace-item">
                    <strong>${t.ok ? '●' : '▲'} ${esc(t.tool)}</strong>
                    <div class="mono" style="font-size:11px;color:var(--soil-soft);word-break:break-word;">${esc(t.summary || '')}</div>
                  </div>
                `).join('')
            }
          </div>

          <div class="surface surface-paper stack-sm">
            <div class="row-between">
              <strong>Session PDFs</strong>
              <span class="chip chip--terracotta">${state.sessionPdfs.length}</span>
            </div>
            ${state.sessionPdfs.length === 0
              ? '<p style="font-size:12.5px;color:var(--soil-soft);">Generated PDFs appear here for instant download.</p>'
              : state.sessionPdfs.map((fn) => `
                  <button type="button" class="btn btn--sm btn--outline-dark" data-dl="${esc(fn)}" style="justify-content:space-between;width:100%;">
                    <span style="overflow:hidden;text-overflow:ellipsis;">${esc(fn)}</span>
                    <span>Download</span>
                  </button>
                `).join('')
            }
          </div>
        </div>
      </div>
    `;

    const log = document.getElementById('chat-log');
    log.scrollTop = log.scrollHeight;

    document.getElementById('chat-engine-sel').onchange = (e) => {
      state.aiEngine = e.target.value;
      localStorage.setItem('wbs_ai_engine', state.aiEngine);
    };
    document.getElementById('chat-clear-btn').onclick = () => {
      state.chatMessages = [];
      state.toolTrace = [];
      renderAssistant(main);
    };
    main.querySelectorAll('[data-q]').forEach((b) => {
      b.onclick = () => { document.getElementById('chat-input').value = b.dataset.q; };
    });
    main.querySelectorAll('[data-dl]').forEach((b) => {
      b.onclick = () => downloadPdf(b.dataset.dl);
    });

    document.getElementById('chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = document.getElementById('chat-input');
      const text = inp.value.trim();
      if (!text) return;
      state.chatMessages.push({ role: 'user', content: text });
      inp.value = '';
      renderAssistant(main);
      const sendBtn = document.getElementById('chat-send-btn');
      sendBtn.disabled = true;
      const sendLbl = sendBtn.querySelector('.split-cta__label');
      if (sendLbl) sendLbl.textContent = 'Thinking...';
      try {
        let res;
        if (state.aiEngine === 'colab') {
          res = await api('/api/ai/chat', {
            method: 'POST',
            body: JSON.stringify({ message: text, history: state.chatMessages.slice(-8) }),
          });
        } else {
          res = await api('/api/cloud/chat', {
            method: 'POST',
            body: JSON.stringify({ engine: state.aiEngine, message: text, history: state.chatMessages.slice(-6) }),
          });
        }
        state.chatMessages.push({ role: 'assistant', content: res.reply || 'Done.' });
        state.toolTrace = res.tool_trace || [];
        (res.generated_files || []).forEach((fn) => {
          const base = fn.split(/[\\/]/).pop();
          if (base && !state.sessionPdfs.includes(base)) state.sessionPdfs.unshift(base);
        });
        if (state.aiEngine === 'colab') await loadWorkspaceData();
      } catch (err) {
        state.chatMessages.push({ role: 'assistant', content: `Error: ${err.message}` });
      }
      renderAssistant(main);
    };
  }

  function renderTeachers(main) {
    const canManage = isHeadAdmin();
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div>
            <h2 style="font-size:20px;font-weight:600;">School Posts</h2>
            <p style="font-size:12.5px;color:var(--bone-soft);">Default WB posts included. Only HM or TIC is mandatory. Add custom posts anytime.</p>
          </div>
          <span class="chip chip--lilac">${state.posts.length} posts</span>
        </div>
        <div class="row-wrap">
          ${state.posts.map((p) => `<span class="chip ${p.is_head_role ? 'chip--chartreuse' : 'chip--paper'}">${esc(p.name)}${p.is_head_role ? ' (Head)' : ''}</span>`).join('')}
        </div>
        ${canManage ? `
          <form id="add-post-form" class="row-wrap" style="padding-top:6px;">
            <input id="new-post-name" class="input" style="max-width:260px;height:38px;" required placeholder="Custom post (e.g., Librarian)" />
            <button type="submit" class="btn btn--sm btn--chartreuse">+ Create Custom Post</button>
          </form>
        ` : ''}
      </div>

      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div>
            <h2 style="font-size:20px;font-weight:600;">Teachers &amp; Subjects Roster</h2>
            <p style="font-size:12.5px;color:var(--bone-soft);">Every teacher is listed with their assigned subjects directly beside their name.</p>
          </div>
          <span class="chip chip--chartreuse">${state.teachers.length} active</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Teacher</th>
                <th>Subjects Taught</th>
                <th>Post</th>
                <th>Code</th>
                <th>Account</th>
                <th>Photo</th>
                ${canManage ? '<th>Manage</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${state.teachers.length === 0
                ? `<tr><td colspan="${canManage ? 7 : 6}" style="color:var(--bone-soft);">No teachers added yet. Every teacher added below gets their own login account.</td></tr>`
                : state.teachers.map((t) => `
                    <tr>
                      <td><strong>${esc(t.name)}</strong>${canManage && t.phone ? `<div class="mono" style="font-size:11px;color:var(--bone-faint);">${esc(t.phone)}</div>` : ''}</td>
                      <td>
                        <div class="row-wrap">
                          ${(t.subjects || []).map((s) => `<span class="chip chip--sand">${esc(s)}</span>`).join('') || '<span style="opacity:0.6;">None</span>'}
                        </div>
                      </td>
                      <td><span class="chip chip--lilac">${esc(t.designation)}</span></td>
                      <td class="mono">${esc(t.short_code)}</td>
                      <td>
                        ${t.has_account
                          ? `<span class="chip ${t.account_active === false ? 'chip--oxblood' : 'chip--chartreuse'}">${t.account_active === false ? 'Disabled' : 'Active'}</span>${canManage && t.login_username ? `<div class="mono" style="font-size:11px;color:var(--bone-soft);margin-top:3px;">${esc(t.login_username)}</div>` : ''}`
                          : '<span class="chip chip--terracotta">Missing</span>'}
                      </td>
                      <td><span class="chip ${t.photo_uploaded ? 'chip--chartreuse' : 'chip--oxblood'}">${t.photo_uploaded ? 'Yes' : 'Missing'}</span></td>
                      ${canManage ? `
                        <td>
                          <div class="row-wrap">
                            <button type="button" class="btn btn--sm btn--outline" data-reset-pw="${t.id}" data-tname="${esc(t.name)}">Reset PW</button>
                            <button type="button" class="btn btn--sm ${t.account_active === false ? 'btn--chartreuse' : 'btn--oxblood'}" data-toggle-acct="${t.id}">${t.account_active === false ? 'Enable' : 'Disable'}</button>
                          </div>
                        </td>
                      ` : ''}
                    </tr>
                  `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      ${canManage ? `
      <div class="surface surface-paper stack-md">
        <div class="row-between">
          <h2 style="font-size:19px;font-weight:700;color:var(--soil);">Add / Update Teacher Profile</h2>
          <span class="chip chip--soil">HM / TIC Only</span>
        </div>
        <form id="add-teacher-form" class="stack-sm">
          <div class="grid-3">
            <div class="field"><label>Full Name *</label><input id="t-name" class="input" required placeholder="e.g., Subhasish Ghosh" /></div>
            <div class="field"><label>Short Code *</label><input id="t-code" class="input mono" required maxlength="6" placeholder="e.g., SG" /></div>
            <div class="field">
              <label>Post / Designation *</label>
              <select id="t-post" class="select">
                ${state.posts.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="grid-3">
            <div class="field"><label>Subjects (comma-separated) *</label><input id="t-subs" class="input" required placeholder="Mathematics, Physical Science" /></div>
            <div class="field"><label>Max Periods / Week</label><input id="t-max" class="input tabular" type="number" min="1" max="42" value="28" /></div>
            <div class="field"><label>Phone</label><input id="t-phone" class="input mono" placeholder="9830011202" /></div>
          </div>
          <div class="grid-3">
            <div class="field"><label>Login Username * (Unique)</label><input id="t-user" class="input mono" required minlength="3" placeholder="e.g., sg_teacher" /></div>
            <div class="field"><label>Account Password * (min 8 chars)</label><input id="t-pass" class="input" type="password" required minlength="8" placeholder="Mandatory personal login" /></div>
            <div class="field"><label>Passport Photo (Optional)</label><input id="t-photo" class="input" type="file" accept="image/png,image/jpeg,image/webp" style="padding-top:9px;" /></div>
          </div>
          <div class="row-between" style="padding-top:4px;">
            <span style="font-size:12px;color:var(--soil-soft);">Every teacher automatically receives their own encrypted login account.</span>
            ${splitCta('Save Teacher & Account', 'soil', 'type="submit"')}
          </div>
        </form>
      </div>
      ` : ''}
    `;

    const addPostForm = document.getElementById('add-post-form');
    if (addPostForm) {
      addPostForm.onsubmit = async (e) => {
        e.preventDefault();
        const name = document.getElementById('new-post-name').value.trim();
        try {
          await api('/api/posts', { method: 'POST', body: JSON.stringify({ name }) });
          await loadWorkspaceData();
          toast(`Created post "${name}"`, 'ok');
          renderTeachers(main);
        } catch (err) { toast(err.message, 'err'); }
      };
    }

    const addTeacherForm = document.getElementById('add-teacher-form');
    if (addTeacherForm) {
      addTeacherForm.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.append('name', document.getElementById('t-name').value.trim());
        fd.append('short_code', document.getElementById('t-code').value.trim().toUpperCase());
        fd.append('designation', document.getElementById('t-post').value);
        fd.append('subjects', document.getElementById('t-subs').value.trim());
        fd.append('max_periods_per_week', document.getElementById('t-max').value || '28');
        fd.append('phone', document.getElementById('t-phone').value.trim());
        fd.append('login_username', document.getElementById('t-user').value.trim());
        fd.append('login_password', document.getElementById('t-pass').value);
        const photoFile = document.getElementById('t-photo').files[0];
        if (photoFile) fd.append('photo', photoFile);
        try {
          await api('/api/teachers', { method: 'POST', body: fd });
          await loadWorkspaceData();
          toast('Teacher & login account saved to Google Drive!', 'ok');
          renderTeachers(main);
        } catch (err) { toast(err.message, 'err'); }
      };
    }

    main.querySelectorAll('[data-toggle-acct]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/users/${btn.dataset.toggleAcct}/toggle`, { method: 'POST' });
          await loadWorkspaceData();
          toast('Account status updated.', 'ok');
          renderTeachers(main);
        } catch (err) { toast(err.message, 'err'); }
      };
    });

    main.querySelectorAll('[data-reset-pw]').forEach((btn) => {
      btn.onclick = async () => {
        const newPw = window.prompt(`Enter new password (min 8 characters) for ${btn.dataset.tname}:`);
        if (!newPw) return;
        if (newPw.length < 8) { toast('Password must be at least 8 characters.', 'err'); return; }
        try {
          await api(`/api/users/${btn.dataset.resetPw}/reset-password`, {
            method: 'POST',
            body: JSON.stringify({ new_password: newPw }),
          });
          toast(`Password reset for ${btn.dataset.tname}.`, 'ok');
        } catch (err) { toast(err.message, 'err'); }
      };
    });
  }

  function renderOperations(main) {
    const tabs = [
      ['routine', 'Routine Maker'],
      ['proxy', 'Proxy / Substitution'],
      ['classes', 'Classes & Students'],
      ['attendance', 'Attendance'],
      ['mdm', 'Mid-Day Meal'],
      ['notice', 'Notice PDF'],
    ];
    main.innerHTML = `
      <div class="surface surface-moss stack-md">
        <div class="row-between">
          <h2 style="font-size:20px;font-weight:600;">School Operations</h2>
          <div class="seg-bar">
            ${tabs.map(([k, lbl]) => `<button type="button" class="seg-btn ${state.opsTab === k ? 'is-active' : ''}" data-op="${k}">${lbl}</button>`).join('')}
          </div>
        </div>
        <div id="ops-body"></div>
        <pre id="ops-result" class="surface surface-sand mono" style="font-size:12px;overflow-x:auto;padding:14px;display:none;"></pre>
      </div>
    `;

    main.querySelectorAll('[data-op]').forEach((b) => {
      b.onclick = () => { state.opsTab = b.dataset.op; renderOperations(main); };
    });

    const body = document.getElementById('ops-body');
    const out = document.getElementById('ops-result');
    const showResult = (obj) => {
      out.style.display = 'block';
      out.textContent = JSON.stringify(obj, null, 2);
      if (obj && obj.filename) {
        if (!state.sessionPdfs.includes(obj.filename)) state.sessionPdfs.unshift(obj.filename);
        toast(`PDF created: ${obj.filename}`, 'ok');
      }
    };

    if (state.opsTab === 'routine') {
      body.innerHTML = `
        <form id="op-routine-form" class="grid-3">
          <div class="field"><label>Periods / Day (Mon–Fri)</label><input id="rt-ppd" class="input" type="number" min="4" max="8" value="8" /></div>
          <div class="field"><label>Saturday Periods</label><input id="rt-sat" class="input" type="number" min="0" max="8" value="4" /></div>
          <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn--chartreuse">Generate Clash-Free Routine</button></div>
        </form>
      `;
      document.getElementById('op-routine-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', {
            method: 'POST',
            body: JSON.stringify({
              tool: 'generate_master_routine',
              args: { periods_per_day: +document.getElementById('rt-ppd').value, saturday_periods: +document.getElementById('rt-sat').value },
            }),
          });
          showResult(res);
          await loadWorkspaceData();
        } catch (err) { toast(err.message, 'err'); }
      };
    } else if (state.opsTab === 'proxy') {
      body.innerHTML = `
        <form id="op-proxy-form" class="grid-3">
          <div class="field">
            <label>Absent Teacher</label>
            <select id="px-teacher" class="select">${state.teachers.map((t) => `<option value="${esc(t.short_code)}">${esc(t.name)} (${esc(t.short_code)})</option>`).join('')}</select>
          </div>
          <div class="field"><label>Date</label><input id="px-date" class="input" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn--chartreuse">Find Proxies &amp; Slip PDF</button></div>
        </form>
      `;
      document.getElementById('op-proxy-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', {
            method: 'POST',
            body: JSON.stringify({
              tool: 'mark_teacher_absent_and_find_proxies',
              args: { teacher_name: document.getElementById('px-teacher').value, date: document.getElementById('px-date').value, leave_status: 'CL' },
            }),
          });
          showResult(res);
          await loadWorkspaceData();
        } catch (err) { toast(err.message, 'err'); }
      };
    } else if (state.opsTab === 'classes') {
      body.innerHTML = `
        <div class="grid-2">
          <form id="op-class-form" class="stack-sm">
            <strong>Add Class / Section</strong>
            <div class="grid-3">
              <div class="field"><label>Class</label><input id="cl-name" class="input" required placeholder="Class X" /></div>
              <div class="field"><label>Section</label><input id="cl-sec" class="input" value="A" maxlength="2" /></div>
              <div class="field"><label>Room No</label><input id="cl-room" class="input" placeholder="Room 101" /></div>
            </div>
            <button type="submit" class="btn btn--chartreuse">Add Class</button>
          </form>
          <form id="op-student-form" class="stack-sm">
            <strong>Add Student</strong>
            <div class="grid-2">
              <div class="field"><label>Class</label><select id="st-class" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
              <div class="field"><label>Roll No</label><input id="st-roll" class="input" type="number" min="1" required /></div>
            </div>
            <div class="grid-2">
              <div class="field"><label>Student Name</label><input id="st-name" class="input" required /></div>
              <div class="field"><label>Banglar Shiksha ID</label><input id="st-bsid" class="input mono" /></div>
            </div>
            <button type="submit" class="btn btn--chartreuse">Add Student</button>
          </form>
        </div>
      `;
      document.getElementById('op-class-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/classes', {
            method: 'POST',
            body: JSON.stringify({
              class_name: document.getElementById('cl-name').value.trim(),
              section: document.getElementById('cl-sec').value.trim().toUpperCase(),
              room_no: document.getElementById('cl-room').value.trim(),
            }),
          });
          showResult(res);
          await loadWorkspaceData();
          renderOperations(main);
        } catch (err) { toast(err.message, 'err'); }
      };
      document.getElementById('op-student-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/students', {
            method: 'POST',
            body: JSON.stringify({
              class_id: +document.getElementById('st-class').value,
              roll_no: +document.getElementById('st-roll').value,
              name: document.getElementById('st-name').value.trim(),
              banglar_shiksha_id: document.getElementById('st-bsid').value.trim(),
            }),
          });
          showResult(res);
          await loadWorkspaceData();
        } catch (err) { toast(err.message, 'err'); }
      };
    } else if (state.opsTab === 'attendance') {
      body.innerHTML = `
        <form id="op-att-form" class="grid-4">
          <div class="field"><label>Class-Section</label><input id="at-cls" class="input" required placeholder="Class X-A" /></div>
          <div class="field"><label>Date</label><input id="at-date" class="input" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="field"><label>Absent Rolls</label><input id="at-rolls" class="input" placeholder="e.g., 2, 5, 9" /></div>
          <div class="field" style="justify-content:flex-end;"><button type="submit" class="btn btn--chartreuse">Save Attendance</button></div>
        </form>
      `;
      document.getElementById('op-att-form').onsubmit = async (e) => {
        e.preventDefault();
        const raw = document.getElementById('at-cls').value.trim();
        const parts = raw.split('-');
        const rolls = document.getElementById('at-rolls').value.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => !isNaN(n));
        try {
          const res = await api('/api/tools/call', {
            method: 'POST',
            body: JSON.stringify({
              tool: 'record_student_attendance',
              args: { class_name: parts[0].trim(), section: (parts[1] || 'A').trim(), date: document.getElementById('at-date').value, absent_rolls: rolls },
            }),
          });
          showResult(res);
        } catch (err) { toast(err.message, 'err'); }
      };
    } else if (state.opsTab === 'mdm') {
      body.innerHTML = `
        <form id="op-mdm-form" class="grid-4">
          <div class="field"><label>Date</label><input id="md-date" class="input" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="field"><label>Primary Fed (I–V)</label><input id="md-prim" class="input" type="number" min="0" value="0" /></div>
          <div class="field"><label>Upper Primary (VI–VIII)</label><input id="md-upper" class="input" type="number" min="0" value="0" /></div>
          <div class="field"><label>Menu</label><input id="md-menu" class="input" required placeholder="Rice, Dal, Egg Curry" /></div>
          <button type="submit" class="btn btn--chartreuse">Log MDM &amp; Calc Rice</button>
        </form>
      `;
      document.getElementById('op-mdm-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', {
            method: 'POST',
            body: JSON.stringify({
              tool: 'log_mid_day_meal',
              args: {
                date: document.getElementById('md-date').value,
                primary_count: +document.getElementById('md-prim').value,
                upper_primary_count: +document.getElementById('md-upper').value,
                menu: document.getElementById('md-menu').value.trim(),
              },
            }),
          });
          showResult(res);
        } catch (err) { toast(err.message, 'err'); }
      };
    } else if (state.opsTab === 'notice') {
      body.innerHTML = `
        <form id="op-notice-form" class="stack-sm">
          <div class="grid-3">
            <div class="field"><label>Notice Title (English or Bengali)</label><input id="nt-title" class="input" required /></div>
            <div class="field"><label>Memo / Notice No.</label><input id="nt-no" class="input mono" required placeholder="WBS/2026/01" /></div>
            <div class="field"><label>Date</label><input id="nt-date" class="input" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          </div>
          <div class="field"><label>Notice Body (English or Bengali)</label><textarea id="nt-body" class="textarea" required></textarea></div>
          <button type="submit" class="btn btn--chartreuse">Generate Printable Notice PDF</button>
        </form>
      `;
      document.getElementById('op-notice-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', {
            method: 'POST',
            body: JSON.stringify({
              tool: 'export_notice_pdf',
              args: {
                title: document.getElementById('nt-title').value.trim(),
                notice_no: document.getElementById('nt-no').value.trim(),
                date: document.getElementById('nt-date').value,
                body_text: document.getElementById('nt-body').value.trim(),
              },
            }),
          });
          showResult(res);
          await loadWorkspaceData();
        } catch (err) { toast(err.message, 'err'); }
      };
    }
  }

  function renderPdfs(main) {
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div>
            <h2 style="font-size:20px;font-weight:600;">PDF Archive (Google Drive)</h2>
            <p style="font-size:12.5px;color:var(--bone-soft);">Protected downloads — files stream directly from the school's Drive via authenticated session.</p>
          </div>
          <button type="button" id="pdf-refresh-btn" class="btn btn--sm btn--chartreuse">Refresh</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Filename</th><th>Size</th><th>Created</th><th>Action</th></tr></thead>
            <tbody>
              ${state.pdfs.length === 0
                ? '<tr><td colspan="4" style="color:var(--bone-soft);">No PDFs generated yet.</td></tr>'
                : state.pdfs.map((p) => `
                    <tr>
                      <td class="mono">${esc(p.filename)}</td>
                      <td class="tabular">${esc(p.size_kb)} KB</td>
                      <td class="mono" style="font-size:12px;">${esc(p.modified)}</td>
                      <td><button type="button" class="btn btn--sm btn--chartreuse" data-dl="${esc(p.filename)}">Download</button></td>
                    </tr>
                  `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
    document.getElementById('pdf-refresh-btn').onclick = async () => { await loadWorkspaceData(); renderPdfs(main); };
    main.querySelectorAll('[data-dl]').forEach((b) => { b.onclick = () => downloadPdf(b.dataset.dl); });
  }

  // HM / TIC ONLY — PRIVATE AUDIT HISTORY
  function renderAudit(main) {
    const q = state.auditFilter.toLowerCase();
    const filtered = state.auditLogs.filter((l) =>
      !q || `${l.actor_name} ${l.actor_post} ${l.action} ${l.target} ${l.details_json}`.toLowerCase().includes(q)
    );
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div>
            <h2 style="font-size:20px;font-weight:600;">Activity History (Audit Log)</h2>
            <p style="font-size:12.5px;color:var(--bone-soft);">Visible exclusively to <strong>HM / TIC</strong>. Every app action is recorded silently on the server with timestamp and actor.</p>
          </div>
          <span class="chip chip--lilac">HM / TIC Only · ${filtered.length} entries</span>
        </div>
        <div class="row-wrap">
          <input id="audit-search" class="input" style="max-width:340px;height:38px;" placeholder="Filter by teacher, action, or target..." value="${esc(state.auditFilter)}" />
          <button type="button" id="audit-refresh-btn" class="btn btn--sm btn--chartreuse">Refresh Log</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Time (IST)</th>
                <th>User</th>
                <th>Post</th>
                <th>Action</th>
                <th>Target</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0
                ? '<tr><td colspan="6" style="color:var(--bone-soft);">No matching activity records found.</td></tr>'
                : filtered.map((l) => `
                    <tr>
                      <td class="mono" style="font-size:11.5px;white-space:nowrap;">${esc(l.timestamp)}</td>
                      <td><strong>${esc(l.actor_name)}</strong></td>
                      <td><span class="chip chip--sand">${esc(l.actor_post)}</span></td>
                      <td><span class="chip chip--chartreuse">${esc(l.action)}</span></td>
                      <td class="mono" style="font-size:12px;">${esc(l.target || '—')}</td>
                      <td class="mono" style="font-size:11px;color:var(--bone-soft);max-width:260px;word-break:break-word;">${esc(String(l.details_json || '').slice(0, 180))}</td>
                    </tr>
                  `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
    document.getElementById('audit-search').oninput = (e) => {
      state.auditFilter = e.target.value;
      renderAudit(main);
    };
    document.getElementById('audit-refresh-btn').onclick = async () => {
      await loadWorkspaceData();
      renderAudit(main);
    };
  }

  // Register PWA service worker for Android install / PWABuilder APK
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Boot
  render();
  pollBridgeStatus();
})();
