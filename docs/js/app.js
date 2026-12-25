/* ==========================================================================
   WB School AI Manager v2 — Frontend (English Only · Loam o03 · Zero Cache)
   Choices locked in USER_CHOICES_CHECKLIST.md (Q1–Q14).
   Zero localStorage · Zero offline SW cache · Token in tab-only sessionStorage.
   ========================================================================== */
(function () {
  'use strict';

  const CONFIG = window.WB_SCHOOL_CONFIG || {};
  const BRIDGE_URL = (CONFIG.BRIDGE_URL || '').replace(/\/+$/, '');
  const POLL_WAKING_MS = CONFIG.POLL_WAKING_MS || 3500;
  const POLL_IDLE_MS = CONFIG.POLL_IDLE_MS || 12000;

  const DEFAULT_POSTS_PREVIEW = [
    { name: 'Admin', badge: 'Head · Setup Mandatory' },
    { name: 'HM', badge: 'Head' },
    { name: 'TIC', badge: 'Head' },
    { name: 'Assistant Teacher', badge: '' },
    { name: 'Para-Teacher', badge: '' },
    { name: 'Exam Secretary', badge: '' },
    { name: 'MDM In-Charge', badge: '' },
    { name: 'Clerk', badge: '' },
  ];

  const DAYS_GRID = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ARROW_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

  // Clean up any legacy localStorage keys (strict Q9 compliance!)
  try { localStorage.clear(); } catch (_) {}

  const state = {
    token: sessionStorage.getItem('wbs_token') || '', // Tab-only token (Q9: Option B)
    user: null,
    school: null,
    currentSession: String(new Date().getFullYear()),
    setupRequired: null,
    brain: {
      status: 'offline',
      stage: 'Connecting to Render Bridge...',
      progress_pct: 0,
      eta_seconds: null,
      model_name: 'gemini-2.5-flash',
      drive_connected: false,
      colab_reachable: false,
    },
    activeView: 'overview',
    opsTab: 'routine',
    posts: [],
    teachers: [],
    users: [],
    classes: [],
    students: [],
    selectedClassFilter: '',
    selectedRemarksStudent: null,
    remarksList: [],
    routineClassId: null,
    routineCells: [],
    pdfs: [],
    sessionsMeta: [],
    pendingPromotionCount: 0,
    archiveLabel: '',
    archiveResource: 'students',
    archiveRows: [],
    auditLogs: [],
    auditFilter: '',
    stats: { teachers: 0, photos: 0, classes: 0, students: 0, routines: 0, exams: 0, pdfs: 0 },
    chatMessages: [],
    pendingApprovals: [],
    toolTrace: [],
    sessionPdfs: [],
    wizardPosts: [],
    pollTimer: null,
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function splitCta(label, variant = 'chartreuse', attrs = '') {
    return `<button class="split-cta" data-variant="${variant}" ${attrs}><span class="split-cta__label">${esc(label)}</span><span class="split-cta__circle" aria-hidden="true">${ARROW_SVG}</span></button>`;
  }

  function formatEta(sec) {
    if (sec == null || sec <= 0) return '';
    const m = Math.floor(sec / 60), s = sec % 60;
    return m > 0 ? `~${m}m ${s}s left` : `~${s}s left`;
  }

  function todayIstIso(offsetDays = 0) {
    const dt = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(dt);
  }

  function bindFieldLabels(root) {
    if (!root) return;
    let seq = 0;
    root.querySelectorAll('.field').forEach((wrap) => {
      const lbl = wrap.querySelector('label');
      const ctrl = wrap.querySelector('input, select, textarea');
      if (!lbl || !ctrl) return;
      if (!ctrl.id) ctrl.id = `wbs-auto-field-${Date.now().toString(36)}-${++seq}`;
      lbl.setAttribute('for', ctrl.id);
    });
  }

  async function withBusy(btn, fn) {
    if (btn && btn.disabled) return;
    const prevDis = btn ? btn.disabled : false;
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    try { return await fn(); }
    finally { if (btn) { btn.disabled = prevDis; btn.removeAttribute('aria-busy'); } }
  }

  function openModal({ title, description = '', fields = [], submitLabel = 'Save', secondaryLabel = '', onSecondary = null, onSubmit }) {
    const old = document.getElementById('wbs-modal-backdrop');
    if (old) old.remove();
    const bd = document.createElement('div');
    bd.id = 'wbs-modal-backdrop';
    bd.className = 'modal-backdrop';
    bd.setAttribute('role', 'dialog');
    bd.setAttribute('aria-modal', 'true');
    bd.setAttribute('aria-label', title);
    const fieldsHtml = fields.map((f, i) => {
      const fid = `wbs-mf-${i}`;
      if (f.type === 'select') {
        return `<div class="field"><label for="${fid}">${esc(f.label)}</label><select id="${fid}" class="select" ${f.required ? 'required' : ''}>${(f.options || []).map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`;
      }
      return `<div class="field"><label for="${fid}">${esc(f.label)}</label><input id="${fid}" class="input ${f.mono ? 'mono' : ''}" type="${esc(f.type || 'text')}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" ${f.required ? 'required' : ''} ${f.minLength ? `minlength="${f.minLength}"` : ''} autocomplete="${f.type === 'password' ? 'new-password' : 'off'}" /></div>`;
    }).join('');
    bd.innerHTML = `
      <form class="modal-card" id="wbs-modal-form">
        <h2>${esc(title)}</h2>
        ${description ? `<p style="font-size:13px;color:var(--soil-soft);">${esc(description)}</p>` : ''}
        <div id="wbs-modal-err" class="notice-box" hidden></div>
        ${fieldsHtml}
        <div class="row-between" style="padding-top:6px;">
          <div class="row-wrap">
            ${secondaryLabel ? `<button type="button" id="wbs-modal-sec" class="btn btn--sm btn--oxblood">${esc(secondaryLabel)}</button>` : ''}
          </div>
          <div class="row-wrap">
            <button type="button" id="wbs-modal-cancel" class="btn btn--sm btn--outline-dark">Cancel</button>
            <button type="submit" id="wbs-modal-ok" class="btn btn--sm btn--soil">${esc(submitLabel)}</button>
          </div>
        </div>
      </form>`;
    document.body.appendChild(bd);
    const close = () => bd.remove();
    bd.onclick = (e) => { if (e.target === bd) close(); };
    bd.querySelector('#wbs-modal-cancel').onclick = close;
    const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
    const first = bd.querySelector('input, select');
    if (first) first.focus();
    const secBtn = bd.querySelector('#wbs-modal-sec');
    if (secBtn && onSecondary) {
      secBtn.onclick = () => withBusy(secBtn, async () => {
        try { await onSecondary(); document.removeEventListener('keydown', onKey); close(); }
        catch (ex) { const err = bd.querySelector('#wbs-modal-err'); err.textContent = ex.message; err.hidden = false; }
      });
    }
    bd.querySelector('#wbs-modal-form').onsubmit = (e) => {
      e.preventDefault();
      const vals = {};
      fields.forEach((f, i) => { vals[f.name] = bd.querySelector(`#wbs-mf-${i}`).value; });
      const okBtn = bd.querySelector('#wbs-modal-ok');
      withBusy(okBtn, async () => {
        try { await onSubmit(vals); document.removeEventListener('keydown', onKey); close(); }
        catch (ex) { const err = bd.querySelector('#wbs-modal-err'); err.textContent = ex.message; err.hidden = false; }
      });
    };
  }

  function toast(msg, kind) {
    const host = document.getElementById('toast-host');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' toast--err' : kind === 'ok' ? ' toast--ok' : '');
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 4400);
  }

  function isHead() { return !!(state.user && state.user.is_admin); }
  function isSuperAdmin() { return !!(state.user && state.user.is_super_admin); }
  function isCTOf(classId) { return !!(state.user && (state.user.ct_class_ids || []).includes(Number(classId))); }

  async function api(path, options = {}) {
    // Do NOT send custom Cache-Control request header (breaks CORS preflight); fetch cache:'no-store' handles it cleanly!
    const headers = Object.assign({}, options.headers || {});
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(`${BRIDGE_URL}${path}`, Object.assign({ cache: 'no-store' }, options, { headers }));
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : await resp.text();
    if (!resp.ok) {
      const msg = (data && (data.detail || data.error)) || `Request failed (${resp.status})`;
      if (resp.status === 401 && path !== '/api/auth/login' && path !== '/api/setup/complete' && state.token) {
        state.token = '';
        state.user = null;
        try { sessionStorage.removeItem('wbs_token'); } catch (_) {}
        toast(msg || 'Session ended. Please sign in again.', 'err');
        render();
      }
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function downloadPdf(filename) {
    try {
      const resp = await fetch(`${BRIDGE_URL}/api/pdfs/download/${encodeURIComponent(filename)}`, {
        cache: 'no-store',
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      });
      if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`Downloaded ${filename}`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  // ==========================================================================
  // LIVE COLAB BRAIN STATUS (% AWAKENED + ETA)
  // ==========================================================================
  function wakeBarHtml() {
    const b = state.brain;
    const cls = b.status === 'ready' ? 'is-ready' : b.status === 'waking' ? 'is-waking' : '';
    const dotCls = b.status === 'ready' ? 'dot--ready' : b.status === 'waking' ? 'dot--waking' : 'dot--offline';
    const eta = formatEta(b.eta_seconds);
    const label = b.status === 'ready' ? 'Brain Ready · 100%' : b.status === 'waking' ? `Waking Brain · ${b.progress_pct}%` : 'Brain Offline · 0%';
    return `
      <div class="wake-bar-card ${cls}">
        <div class="wake-bar-row">
          <div class="row-wrap">
            <span class="dot ${dotCls}"></span>
            <strong style="font-size:13px;letter-spacing:0.03em;text-transform:uppercase;">${esc(label)}</strong>
            ${eta ? `<span class="chip chip--terracotta tabular">${esc(eta)}</span>` : ''}
            ${b.drive_connected ? `<span class="chip chip--chartreuse">Drive Connected</span>` : ''}
          </div>
          <span class="mono" style="font-size:12px;color:var(--bone-soft);">${esc(b.model_name || 'API AI')}</span>
        </div>
        <div class="wake-track" role="progressbar" aria-label="Colab Brain wake progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${b.progress_pct}"><div class="wake-fill" style="width:${b.progress_pct}%"></div></div>
        <div style="font-size:12.5px;color:var(--bone-soft);">${esc(b.stage || '')}</div>
      </div>`;
  }

  async function pollBridgeStatus() {
    try {
      const resp = await fetch(`${BRIDGE_URL}/api/bridge/status`, { cache: 'no-store' });
      if (resp.ok) {
        const prev = state.brain.colab_reachable;
        state.brain = await resp.json();
        if (state.brain.colab_reachable && (!prev || state.setupRequired === null)) {
          await checkSetupAndSession();
        } else {
          refreshStatusOnly();
        }
      }
    } catch (_) {
      state.brain = Object.assign({}, state.brain, {
        status: 'offline', progress_pct: 0, eta_seconds: null, colab_reachable: false, drive_connected: false,
        stage: 'Connecting to Render Bridge (free tier wakes in ~20–30s)...',
      });
      refreshStatusOnly();
    }
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(pollBridgeStatus, state.brain.status === 'waking' ? POLL_WAKING_MS : POLL_IDLE_MS);
  }

  function refreshStatusOnly() {
    const a = document.getElementById('auth-wake-slot'); if (a) a.innerHTML = wakeBarHtml();
    const b = document.getElementById('app-wake-slot'); if (b) b.innerHTML = wakeBarHtml();
    const p = document.getElementById('topbar-brain-pill');
    if (p) {
      const st = state.brain.status;
      p.className = `chip ${st === 'ready' ? 'chip--chartreuse' : st === 'waking' ? 'chip--terracotta' : 'chip--oxblood'}`;
      p.textContent = st === 'ready' ? 'Brain 100%' : st === 'waking' ? `Waking ${state.brain.progress_pct}%` : 'Brain Offline';
    }
    const lb = document.getElementById('login-submit-btn');
    if (lb) {
      lb.disabled = !state.brain.colab_reachable;
      const lbl = lb.querySelector('.split-cta__label');
      if (lbl) lbl.textContent = state.brain.colab_reachable ? 'Sign In' : 'Waiting for Brain';
    }
  }

  async function checkSetupAndSession() {
    if (!state.brain.colab_reachable) { render(); return; }
    try {
      const st = await api('/api/setup/status');
      state.setupRequired = !!st.setup_required;
      state.school = st.school || null;
      state.currentSession = st.current_session || state.currentSession;
      if (state.setupRequired) {
        state.token = ''; sessionStorage.removeItem('wbs_token'); state.user = null;
        render(); return;
      }
      if (state.token) {
        try {
          const me = await api('/api/auth/me');
          state.user = me.user;
          state.currentSession = me.current_session || state.currentSession;
          await loadWorkspaceData();
        } catch (_) {
          state.token = ''; sessionStorage.removeItem('wbs_token'); state.user = null;
        }
      }
    } catch (_) { state.setupRequired = null; }
    render();
  }

  async function loadWorkspaceData() {
    if (!state.token || !state.brain.colab_reachable) return;
    try {
      const [ov, pRes, tRes, cRes, sRes, pdfRes] = await Promise.all([
        api('/api/dashboard/overview'),
        api('/api/posts'),
        api('/api/teachers'),
        api('/api/classes'),
        api('/api/students'),
        api('/api/pdfs'),
      ]);
      state.stats = ov.stats || state.stats;
      state.school = ov.school || state.school;
      state.currentSession = ov.current_session || state.currentSession;
      state.posts = pRes.posts || [];
      state.teachers = tRes.teachers || [];
      state.classes = cRes.classes || [];
      state.students = sRes.students || [];
      state.pdfs = pdfRes.pdfs || [];
      if (!state.routineClassId && state.classes.length) state.routineClassId = state.classes[0].id;
      if (isHead()) {
        const [aRes, sessRes] = await Promise.all([api('/api/audit-logs?limit=200'), api('/api/sessions')]);
        state.auditLogs = aRes.logs || [];
        state.sessionsMeta = sessRes.sessions || [];
        state.pendingPromotionCount = Number(sessRes.pending_promotion_count || 0);
      }
      if (isSuperAdmin()) {
        const uRes = await api('/api/users');
        state.users = uRes.users || [];
      }
    } catch (e) {
      if (e.status === 401) {
        state.token = ''; sessionStorage.removeItem('wbs_token'); state.user = null;
        toast(e.message || 'Session ended.', 'err');
        render();
      }
    }
  }

  // ==========================================================================
  // ROOT RENDER
  // ==========================================================================
  function render() {
    const authEl = document.getElementById('auth-screen');
    const shellEl = document.getElementById('app-shell');
    if (state.user && state.token) {
      authEl.hidden = true; shellEl.hidden = false;
      renderSidebar(); renderTopbar(); renderMain(); renderFooter();
    } else {
      shellEl.hidden = true; authEl.hidden = false;
      if (state.brain.colab_reachable && state.setupRequired === true) renderSetupWizard(authEl);
      else renderLogin(authEl);
    }
  }

  // ==========================================================================
  // LOGIN SCREEN
  // ==========================================================================
  function renderLogin(el) {
    el.innerHTML = `
      <div class="auth-box stack-md">
        <div class="row-between">
          <div class="brand-wordmark">wb school ai</div>
          <span class="chip chip--lilac">No-Index · Zero Cache</span>
        </div>
        <div id="auth-wake-slot" role="status" aria-live="polite">${wakeBarHtml()}</div>
        <div class="surface surface-moss stack-md">
          <div>
            <h1 style="font-size:24px;font-weight:600;color:var(--paper);">Sign in to School Workspace</h1>
            <p style="font-size:13px;color:var(--bone-soft);margin-top:4px;">Strictly 1 active device per account. Signing in elsewhere ends the previous session automatically.</p>
          </div>
          <div id="login-err" class="notice-box" role="alert" hidden></div>
          <form id="login-form" class="stack-sm">
            <div class="field"><label>Username</label><input id="l-user" class="input" required autocomplete="off" placeholder="Enter your username" /></div>
            <div class="field"><label>Password</label><input id="l-pass" class="input" type="password" required autocomplete="off" placeholder="Enter password" /></div>
            ${splitCta(state.brain.colab_reachable ? 'Sign In' : 'Waiting for Brain', 'chartreuse', `id="login-submit-btn" type="submit" style="align-self:flex-start;" ${state.brain.colab_reachable ? '' : 'disabled'}`)}
          </form>
          ${!state.brain.colab_reachable ? `
            <div style="border-top:1px solid var(--hairline);padding-top:12px;" class="stack-xs">
              <div style="font-size:12.5px;color:var(--bone-soft);">Google blocks websites from auto-starting Colab notebooks. Click below to open Colab (CPU works — no GPU needed!) and press <strong>Runtime → Run all</strong> — this page will automatically track <strong>% awakened &amp; ETA</strong>.</div>
              <a class="btn btn--sm btn--outline" href="${esc(CONFIG.COLAB_NOTEBOOK_URL || 'https://colab.research.google.com/')}" target="_blank" rel="noopener noreferrer" aria-label="Open Colab Brain in a new tab" style="align-self:flex-start;">Open Colab Brain ↗</a>
            </div>
          ` : ''}
        </div>
      </div>`;
    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById('login-err'); err.hidden = true;
      const btn = document.getElementById('login-submit-btn');
      await withBusy(btn, async () => {
        try {
          const res = await api('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ username: document.getElementById('l-user').value.trim(), password: document.getElementById('l-pass').value }),
          });
          state.token = res.access_token;
          sessionStorage.setItem('wbs_token', state.token);
          state.user = res.user;
          await loadWorkspaceData();
          state.activeView = 'overview';
          toast(`Signed in as ${state.user.full_name} (${state.user.post_name})`, 'ok');
          render();
        } catch (ex) { err.textContent = ex.message; err.hidden = false; }
      });
    };
    bindFieldLabels(el);
  }

  // ==========================================================================
  // SETUP WIZARD (Q4: ONLY Admin is mandatory!)
  // ==========================================================================
  function renderSetupWizard(el) {
    el.innerHTML = `
      <div class="auth-box auth-box--wide stack-md">
        <div class="row-between">
          <div class="brand-wordmark">wb school ai</div>
          <span class="chip chip--chartreuse">First-Time Setup · Admin Only</span>
        </div>
        <div id="auth-wake-slot" role="status" aria-live="polite">${wakeBarHtml()}</div>
        <form id="setup-form" class="surface surface-paper stack-md">
          <div>
            <h1 style="font-size:25px;font-weight:700;color:var(--soil);">Create Your School's Supreme Admin</h1>
            <p style="font-size:13px;color:var(--soil-soft);margin-top:4px;">Your Google Drive starts empty. Only the <strong>Admin</strong> account (non-teaching management head) is required now. Add HM/TIC, Posts, Teachers, Classes &amp; Students inside the dashboard.</p>
          </div>
          <div id="su-err" class="notice-box" role="alert" hidden></div>
          <div class="grid-2">
            <div class="field"><label>School Name *</label><input id="su-sname" class="input" required placeholder="e.g., Ballygunge High School (H.S.)" /></div>
            <div class="field"><label>Academic Session Label * (Editable)</label><input id="su-sess" class="input mono" required value="${esc(state.currentSession)}" placeholder="e.g., 2026 or 2026-27" /></div>
          </div>
          <div class="grid-2">
            <div class="field"><label>Address / District</label><input id="su-addr" class="input" placeholder="Kolkata, West Bengal" /></div>
            <div class="field"><label>U-DISE Code</label><input id="su-dise" class="input mono" placeholder="19170100101" /></div>
          </div>
          <div style="border-top:1px solid var(--soil-stroke);padding-top:12px;" class="grid-3">
            <div class="field"><label>Admin Full Name *</label><input id="su-aname" class="input" required placeholder="e.g., System Administrator" /></div>
            <div class="field"><label>Admin Username *</label><input id="su-auser" class="input mono" required minlength="3" placeholder="e.g., admin" /></div>
            <div class="field"><label>Admin Password (min 8 chars) *</label><input id="su-apass" class="input" type="password" required minlength="8" /></div>
          </div>
          <div class="row-wrap" id="su-posts-row">
            ${DEFAULT_POSTS_PREVIEW.map((p) => `<span class="chip ${p.name === 'Admin' ? 'chip--soil' : 'chip--sand'}">${esc(p.name)}${p.badge ? ' · ' + esc(p.badge) : ''}</span>`).join('')}
            ${state.wizardPosts.map((p) => `<span class="chip chip--chartreuse">${esc(p)}</span>`).join('')}
          </div>
          <div class="row-wrap">
            <input id="su-cp" class="input" style="max-width:250px;height:36px;" placeholder="Optional custom post..." />
            <button type="button" id="su-add-cp" class="btn btn--sm btn--outline-dark">+ Add Custom Post</button>
          </div>
          <div class="row-between">
            <span style="font-size:12px;color:var(--soil-soft);">Admin can change/remove HM, TIC, teachers &amp; passwords anytime.</span>
            ${splitCta('Initialize Session & Enter', 'soil', 'type="submit"')}
          </div>
        </form>
      </div>`;
    document.getElementById('su-add-cp').onclick = () => {
      const inp = document.getElementById('su-cp');
      const v = inp.value.trim();
      if (!v) return;
      if (state.wizardPosts.some((x) => x.toLowerCase() === v.toLowerCase()) || DEFAULT_POSTS_PREVIEW.some((x) => x.name.toLowerCase() === v.toLowerCase())) {
        toast(`Post "${v}" is already listed.`, 'err');
        return;
      }
      state.wizardPosts.push(v);
      const chip = document.createElement('span');
      chip.className = 'chip chip--chartreuse';
      chip.textContent = v;
      document.getElementById('su-posts-row').appendChild(chip);
      inp.value = '';
    };
    document.getElementById('setup-form').onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById('su-err'); err.hidden = true;
      try {
        const res = await api('/api/setup/complete', {
          method: 'POST',
          body: JSON.stringify({
            school_name: document.getElementById('su-sname').value.trim(),
            academic_session: document.getElementById('su-sess').value.trim(),
            address: document.getElementById('su-addr').value.trim(),
            dise_code: document.getElementById('su-dise').value.trim(),
            admin_name: document.getElementById('su-aname').value.trim(),
            admin_username: document.getElementById('su-auser').value.trim(),
            admin_password: document.getElementById('su-apass').value,
            custom_posts: state.wizardPosts,
          }),
        });
        state.token = res.access_token;
        sessionStorage.setItem('wbs_token', state.token);
        state.user = res.user;
        state.currentSession = res.current_session || state.currentSession;
        state.setupRequired = false;
        await loadWorkspaceData();
        toast('School initialized inside Google Drive!', 'ok');
        render();
      } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    };
    bindFieldLabels(el);
  }

  // ==========================================================================
  // SHELL: SIDEBAR, TOPBAR, FOOTER
  // ==========================================================================
  function renderSidebar() {
    const items = [
      { id: 'overview', label: 'Overview' },
      { id: 'assistant', label: 'AI Assistant' },
      { id: 'teachers', label: 'Posts & Teachers', count: state.teachers.length },
      { id: 'students', label: 'Classes & Students', count: state.students.length },
      { id: 'operations', label: 'Routine & Ops' },
      { id: 'pdfs', label: 'PDF Archive', count: state.pdfs.length },
    ];
    if (isHead()) {
      items.push({ id: 'sessions', label: 'Sessions & Archive', count: state.sessionsMeta.length });
      items.push({ id: 'audit', label: 'Activity History', count: state.auditLogs.length, audit: true });
    }
    const initials = (state.user.full_name || 'U').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    document.getElementById('sidebar').innerHTML = `
      <div class="row-between" style="padding:0 4px;">
        <div class="brand-wordmark">wb school ai</div>
        <span class="chip chip--lilac">${esc(state.currentSession)}</span>
      </div>
      <div class="org-card">
        <div class="org-name">${esc((state.school && state.school.name) || 'WB School')}</div>
        <div class="org-sub">Session ${esc(state.currentSession)} · Drive</div>
      </div>
      <div class="rail-label">Workspace</div>
      <nav class="sidebar-nav">
        ${items.map((it) => `
          <button type="button" class="rail-link ${it.audit ? 'rail-link--audit' : ''} ${state.activeView === it.id ? 'is-active' : ''}" data-nav="${it.id}">
            <span>${esc(it.label)}</span>
            ${typeof it.count === 'number' ? `<span class="tabular" style="font-size:12px;opacity:0.75;">${it.count}</span>` : ''}
          </button>`).join('')}
      </nav>
      <div class="sidebar-divider"></div>
      <div class="operator-box">
        <div class="avatar">${esc(initials)}</div>
        <div style="min-width:0;flex:1;">
          <div style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(state.user.full_name)}</div>
          <div style="font-size:11px;color:var(--bone-faint);">${esc(state.user.post_name)}${isSuperAdmin() ? ' · Supreme' : isHead() ? ' · Head' : ''}</div>
        </div>
      </div>
      <button type="button" id="logout-btn" class="btn btn--sm btn--oxblood" style="width:100%;">Sign Out</button>`;

    document.querySelectorAll('[data-nav]').forEach((b) => {
      b.onclick = async () => {
        state.activeView = b.dataset.nav;
        document.getElementById('app-shell').classList.remove('is-mobile-open');
        await loadWorkspaceData();
        if (state.activeView === 'operations' && state.routineClassId) await loadRoutineGrid(state.routineClassId);
        render();
      };
    });
    document.getElementById('logout-btn').onclick = async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
      state.token = ''; state.user = null; sessionStorage.removeItem('wbs_token'); render();
    };
  }

  function renderTopbar() {
    const names = {
      overview: 'Overview', assistant: 'AI Assistant', teachers: 'Posts, Teachers & Accounts',
      students: 'Classes & Students', operations: 'Manual Routine & Operations',
      pdfs: 'PDF Archive', sessions: 'Sessions & Read-Only Archive', audit: 'Activity History (Silent Log)',
    };
    const st = state.brain.status;
    document.getElementById('topbar').innerHTML = `
      <div class="topbar-left">
        <button type="button" id="mobile-menu-btn" class="btn btn--sm btn--outline-dark mobile-menu-btn">Menu</button>
        <span class="breadcrumb-org" style="font-size:13.5px;color:var(--soil-soft);">${esc((state.school && state.school.name) || 'WB School')}</span>
        <span style="color:var(--soil-stroke);">/</span>
        <strong style="font-size:15px;color:var(--soil);">${esc(names[state.activeView] || '')}</strong>
      </div>
      <div class="topbar-right">
        <span class="chip chip--soil">Session ${esc(state.currentSession)}</span>
        <span id="topbar-brain-pill" class="chip ${st === 'ready' ? 'chip--chartreuse' : st === 'waking' ? 'chip--terracotta' : 'chip--oxblood'}">
          ${st === 'ready' ? 'Brain 100%' : st === 'waking' ? `Waking ${state.brain.progress_pct}%` : 'Brain Offline'}
        </span>
      </div>`;
    document.getElementById('mobile-menu-btn').onclick = () => document.getElementById('app-shell').classList.add('is-mobile-open');
    document.getElementById('sidebar-scrim').onclick = () => document.getElementById('app-shell').classList.remove('is-mobile-open');
  }

  function renderFooter() {
    document.getElementById('sub-footer').innerHTML = `
      <span>${esc((state.school && state.school.name) || 'WB School AI')} · Session ${esc(state.currentSession)} · Zero Browser Cache</span>
      <span class="mono" style="font-size:11px;">noindex · 1-device lock · Loam o03</span>`;
  }

  function renderMain() {
    const main = document.getElementById('app-main');
    if (state.activeView === 'overview') renderOverview(main);
    else if (state.activeView === 'assistant') renderAssistant(main);
    else if (state.activeView === 'teachers') renderTeachers(main);
    else if (state.activeView === 'students') renderStudents(main);
    else if (state.activeView === 'operations') renderOperations(main);
    else if (state.activeView === 'pdfs') renderPdfs(main);
    else if (state.activeView === 'sessions' && isHead()) renderSessions(main);
    else if (state.activeView === 'audit' && isHead()) renderAudit(main);
    else renderOverview(main);
    bindFieldLabels(main);
  }

  // ==========================================================================
  // VIEW 1: OVERVIEW
  // ==========================================================================
  function renderOverview(main) {
    const s = state.stats;
    const schoolTitle = (state.school && state.school.name) || 'WB School Workspace';
    const checkSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

    // Live SQLite-backed School Setup Checklist matching the exact Paper/Sand/Oxblood design
    const steps = [
      { done: true, title: 'School & Supreme Admin account initialized', sub: `Session ${state.currentSession} created inside Google Drive.`, go: 'overview', btn: 'DONE' },
      { done: s.teachers > 0, title: 'Add HM / TIC & Teachers with subjects', sub: 'Assign posts, subjects beside names, and mandatory personal accounts.', go: 'teachers', btn: s.teachers > 0 ? 'OPEN' : 'START' },
      { done: s.classes > 0, title: 'Create Classes, Sections & Class Teachers', sub: 'Assign 1 CT per section and choose Next Class for promotion.', go: 'students', btn: s.classes > 0 ? 'OPEN' : 'START' },
      { done: s.students > 0, title: 'Add Students into Sections', sub: 'Build the Banglar Shiksha student directory by Class-Section.', go: 'students', btn: s.students > 0 ? 'OPEN' : 'START' },
      { done: s.routines > 0, title: 'Build the first manual routine by hand', sub: 'Fill Mon–Sat periods with live server-side teacher clash guard.', go: 'operations', btn: s.routines > 0 ? 'OPEN' : 'START' },
    ];
    const doneCnt = steps.filter((x) => x.done).length;
    const pct = Math.round((doneCnt / steps.length) * 100);

    main.innerHTML = `
      <div class="hero-slab surface">
        <div style="min-width:0;">
          <h1 class="hero-title">${esc(schoolTitle)}</h1>
          <p class="hero-sub">Session <span class="mono">${esc(state.currentSession)}</span> · Google Drive persistent storage · 1-device lock · zero browser cache.</p>
        </div>
        <div class="row-wrap">
          ${splitCta(isSuperAdmin() ? 'Add Teacher' : 'Open Assistant', 'chartreuse', `type="button" data-go="${isSuperAdmin() ? 'teachers' : 'assistant'}"`)}
          <button type="button" class="btn btn--outline" data-go="students">Classes &amp; Students</button>
          <button type="button" class="btn btn--outline" data-go="operations">Build Routine</button>
        </div>
      </div>

      <div class="checklist-slab surface">
        <div class="row-between">
          <div>
            <h2 style="font-size:21px;font-weight:500;color:var(--soil);">School Setup Checklist</h2>
            <p style="font-size:13px;color:var(--soil-soft);margin-top:2px;">${doneCnt} of ${steps.length} foundational rollout milestones completed (${pct}%)</p>
          </div>
          <button type="button" class="btn btn--sm btn--outline-dark" data-go="teachers">+ Add Faculty</button>
        </div>
        <div class="checklist-progress-track">
          <div class="checklist-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="checklist-grid">
          ${steps.map((st) => `
            <div class="checklist-item">
              <div class="checklist-item__left">
                <span class="checklist-box ${st.done ? 'is-done' : ''}">${st.done ? checkSvg : ''}</span>
                <div>
                  <div class="checklist-item__title ${st.done ? 'is-done' : ''}">${esc(st.title)}</div>
                  <div class="checklist-item__sub">${esc(st.sub)}</div>
                </div>
              </div>
              <button type="button" class="btn btn--sm btn--outline-dark" data-go="${st.go}">${st.btn}</button>
            </div>`).join('')}
        </div>
      </div>

      <div class="grid-4">
        <div class="kpi-dark-card surface">
          <span class="caps">Active Teachers</span>
          <div class="kpi-dark-num">${s.teachers}<span class="kpi-dark-denom">/ ${s.photos} photos</span></div>
          <div class="kpi-dark-meta">Mandatory personal accounts · Active</div>
        </div>
        <div class="kpi-dark-card surface">
          <span class="caps">Students</span>
          <div class="kpi-dark-num">${s.students}<span class="kpi-dark-denom">/ ${s.classes} sec</span></div>
          <div class="kpi-dark-meta">Banglar Shiksha directory</div>
        </div>
        <div class="kpi-dark-card surface">
          <span class="caps">Routine Slots</span>
          <div class="kpi-dark-num">${s.routines}</div>
          <div class="kpi-dark-meta">${s.exams} exam papers scheduled</div>
        </div>
        <div class="kpi-dark-card surface">
          <span class="caps">Saved PDFs</span>
          <div class="kpi-dark-num">${s.pdfs}</div>
          <div class="kpi-dark-meta">Session ${esc(state.currentSession)} on Drive</div>
        </div>
      </div>

      <div id="app-wake-slot" role="status" aria-live="polite">${wakeBarHtml()}</div>

      ${isSuperAdmin() ? `
        <div class="surface surface-oxblood row-between">
          <div>
            <strong>Admin Security Control — Multi-Logout</strong>
            <div style="font-size:12.5px;color:var(--lilac);">Immediately signs out every teacher, HM, TIC, and device across the entire school.</div>
          </div>
          ${splitCta('Force Sign Out All Devices', 'lilac', 'type="button" id="logout-all-btn"')}
        </div>
      ` : ''}`;

    main.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = async () => {
        state.activeView = b.dataset.go;
        if (state.activeView === 'operations' && state.routineClassId) await loadRoutineGrid(state.routineClassId);
        render();
      };
    });
    const lo = document.getElementById('logout-all-btn');
    if (lo) {
      lo.onclick = async () => {
        if (!window.confirm('Sign out ALL devices & users everywhere immediately?')) return;
        try {
          await api('/api/auth/logout-all', { method: 'POST' });
          state.token = ''; state.user = null; sessionStorage.removeItem('wbs_token');
          toast('All devices signed out!', 'ok'); render();
        } catch (e) { toast(e.message, 'err'); }
      };
    }
  }

  // ==========================================================================
  // VIEW 2: AI ASSISTANT WITH STRICT APPROVAL GATE (Q2!)
  // ==========================================================================
  function renderAssistant(main) {
    main.innerHTML = `
      <div class="split-chat">
        <div class="surface surface-moss stack-sm">
          <div class="row-between">
            <div><h1 style="font-size:22px;font-weight:600;color:var(--paper);">AI School Assistant</h1><p style="font-size:12.5px;color:var(--bone-soft);">Permission-gated · 19 school tools · Never modifies records or exports notices without your explicit Approve click.</p></div>
            <div class="row-wrap">
              <span class="chip chip--lilac">${esc(state.brain.model_name || 'API Key AI')}</span>
              <button type="button" id="chat-clear" class="btn btn--sm btn--oxblood">Clear</button>
            </div>
          </div>
          <div id="chat-log" class="chat-log">
            ${state.chatMessages.length === 0 ? '<div class="msg msg--sys">Ask read questions freely. Any requested DB change will appear on the right for Approve &amp; Apply.</div>' : state.chatMessages.map((m) => `<div class="msg ${m.role === 'user' ? 'msg--user' : 'msg--bot'}">${esc(m.content)}</div>`).join('')}
          </div>
          <form id="chat-form" class="row-wrap" style="flex-wrap:nowrap;">
            <input id="chat-input" class="input" placeholder="Ask about your school..." required />
            ${splitCta('Send', 'chartreuse', 'type="submit" id="chat-send-btn"')}
          </form>
        </div>

        <div class="stack-md">
          <div class="surface surface-terracotta stack-sm">
            <div class="row-between"><strong>Pending AI Approvals</strong><span class="chip chip--soil">${state.pendingApprovals.length}</span></div>
            ${state.pendingApprovals.length === 0
              ? '<p style="font-size:12.5px;">No pending database changes.</p>'
              : state.pendingApprovals.map((p) => {
                  const rowsHtml = Object.entries(p.args || {}).map(([k, v]) => `<div><span style="opacity:0.65;">${esc(k)}:</span> <strong>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</strong></div>`).join('');
                  return `
                  <div class="surface surface-paper stack-xs" style="padding:14px;">
                    <strong class="mono" style="font-size:12px;">${esc(String(p.tool || '').replace(/_/g, ' '))}</strong>
                    <div style="font-size:12px;word-break:break-word;line-height:1.45;">${rowsHtml || 'No parameters'}</div>
                    <div class="row-wrap">
                      <button type="button" class="btn btn--sm btn--soil" data-approve="${esc(p.proposal_id)}">Approve &amp; Apply</button>
                      <button type="button" class="btn btn--sm btn--oxblood" data-cancel="${esc(p.proposal_id)}">Cancel</button>
                    </div>
                  </div>`;
                }).join('')}
          </div>

          <div class="surface surface-sand stack-sm">
            <div class="row-between"><strong>Tool Trace</strong><span class="chip chip--soil">Verified</span></div>
            ${state.toolTrace.length === 0 ? '<p style="font-size:12.5px;color:var(--soil-soft);">No calls yet.</p>' : state.toolTrace.map((t) => `<div class="trace-item"><strong>${esc(t.tool)}</strong><div class="mono" style="font-size:11px;">${esc(t.summary || '')}</div></div>`).join('')}
          </div>

          <div class="surface surface-paper stack-sm">
            <div class="row-between"><strong>Session PDFs</strong><span class="chip chip--terracotta">${state.sessionPdfs.length}</span></div>
            ${state.sessionPdfs.length === 0
              ? '<p style="font-size:12.5px;color:var(--soil-soft);">Generated PDFs appear here for instant download.</p>'
              : state.sessionPdfs.map((fn) => `<button type="button" class="btn btn--sm btn--outline-dark" data-chat-dl="${esc(fn)}" style="justify-content:space-between;width:100%;"><span style="overflow:hidden;text-overflow:ellipsis;">${esc(fn)}</span><span>Download</span></button>`).join('')}
          </div>
        </div>
      </div>`;

    const logEl = document.getElementById('chat-log');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
    main.querySelectorAll('[data-chat-dl]').forEach((b) => { b.onclick = () => downloadPdf(b.dataset.chatDl); });

    document.getElementById('chat-clear').onclick = () => { state.chatMessages = []; state.toolTrace = []; renderAssistant(main); };
    main.querySelectorAll('[data-approve]').forEach((b) => {
      b.onclick = async () => {
        try {
          const res = await api(`/api/ai/approve/${encodeURIComponent(b.dataset.approve)}`, { method: 'POST' });
          state.pendingApprovals = state.pendingApprovals.filter((x) => x.proposal_id !== b.dataset.approve);
          state.chatMessages.push({ role: 'assistant', content: `Approved & applied ${res.tool}: ${JSON.stringify(res.result)}` });
          (res.generated_files || []).forEach((fn) => { const base = fn.split(/[\\/]/).pop(); if (base && !state.sessionPdfs.includes(base)) state.sessionPdfs.unshift(base); });
          toast(`Applied ${res.tool}`, 'ok');
          await loadWorkspaceData(); renderAssistant(main);
        } catch (e) { toast(e.message, 'err'); }
      };
    });
    main.querySelectorAll('[data-cancel]').forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/ai/cancel/${encodeURIComponent(b.dataset.cancel)}`, { method: 'POST' });
          state.pendingApprovals = state.pendingApprovals.filter((x) => x.proposal_id !== b.dataset.cancel);
          toast('Cancelled proposed AI change.', 'ok'); renderAssistant(main);
        } catch (e) { toast(e.message, 'err'); }
      };
    });
    document.getElementById('chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = document.getElementById('chat-input');
      const sendBtn = document.getElementById('chat-send-btn');
      const text = inp.value.trim();
      if (!text) return;
      const priorHistory = state.chatMessages.slice(-6);
      state.chatMessages.push({ role: 'user', content: text });
      inp.value = '';
      renderAssistant(main);
      const logNow = document.getElementById('chat-log');
      if (logNow) {
        const wait = document.createElement('div');
        wait.className = 'msg msg--sys';
        wait.textContent = 'Thinking… checking school tools';
        logNow.appendChild(wait);
        logNow.scrollTop = logNow.scrollHeight;
      }
      await withBusy(sendBtn, async () => {
        try {
          const res = await api('/api/ai/chat', { method: 'POST', body: JSON.stringify({ message: text, history: priorHistory }) });
          state.chatMessages.push({ role: 'assistant', content: res.reply });
          state.toolTrace = res.tool_trace || [];
          (res.pending_approvals || []).forEach((p) => state.pendingApprovals.unshift(p));
          (res.generated_files || []).forEach((fn) => { const base = fn.split(/[\\/]/).pop(); if (base && !state.sessionPdfs.includes(base)) state.sessionPdfs.unshift(base); });
          await loadWorkspaceData();
        } catch (err) { state.chatMessages.push({ role: 'assistant', content: `Error: ${err.message}` }); }
        renderAssistant(main);
      });
    };
  }

  // ==========================================================================
  // VIEW 3: POSTS, TEACHERS & ADMIN FULL ACCOUNT CONTROL
  // ==========================================================================
  function renderTeachers(main) {
    const sup = isSuperAdmin();
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div><h1 style="font-size:22px;font-weight:600;color:var(--paper);">Posts &amp; Teachers</h1><p style="font-size:12.5px;color:var(--bone-soft);">Admin is supreme non-teaching head. Add custom posts or safely archive unused ones.</p></div>
          <span class="chip chip--lilac">${state.posts.length} posts</span>
        </div>
        <div class="row-wrap">
          ${state.posts.map((p) => `<span class="chip ${p.is_super_admin ? 'chip--chartreuse' : p.is_head_role ? 'chip--terracotta' : 'chip--paper'}">${esc(p.name)}${sup && !p.is_super_admin ? ` <button type="button" data-del-post="${p.id}" aria-label="Archive ${esc(p.name)} post" style="margin-left:4px;font-weight:800;">×</button>` : ''}</span>`).join('')}
        </div>
        ${sup ? `<form id="add-post-form" class="row-wrap"><input id="np-name" class="input" style="max-width:250px;height:36px;" required placeholder="New custom post" /><button type="submit" class="btn btn--sm btn--chartreuse">+ Create Post</button></form>` : ''}
      </div>

      <div class="surface surface-moss stack-sm">
        <h2 style="font-size:20px;font-weight:600;">Teachers &amp; Subjects Roster</h2>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Teacher</th><th>Subjects Taught</th><th>Post</th><th>Code</th><th>Account</th><th>Photo</th></tr></thead>
            <tbody>
              ${state.teachers.length === 0 ? '<tr><td colspan="6" style="color:var(--bone-soft);">No teachers added yet.</td></tr>' : state.teachers.map((t) => `
                <tr>
                  <td><strong>${esc(t.name)}</strong>${t.login_username ? `<div class="mono" style="font-size:11px;color:var(--bone-faint);">${esc(t.login_username)}</div>` : ''}</td>
                  <td><div class="row-wrap">${(t.subjects || []).map((s) => `<span class="chip chip--sand">${esc(s)}</span>`).join('')}</div></td>
                  <td><span class="chip chip--lilac">${esc(t.designation)}</span></td>
                  <td class="mono">${esc(t.short_code)}</td>
                  <td><span class="chip ${t.account_active ? 'chip--chartreuse' : 'chip--oxblood'}">${t.account_active ? 'Active' : 'Disabled'}</span></td>
                  <td><span class="chip ${t.photo_uploaded ? 'chip--chartreuse' : 'chip--oxblood'}">${t.photo_uploaded ? 'Yes' : 'Missing'}</span></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>

      ${sup ? `
        <div class="surface surface-paper stack-md">
          <div class="row-between"><h2 style="font-size:19px;font-weight:700;color:var(--soil);">Add Teacher / HM / TIC &amp; Mandatory Account</h2><span class="chip chip--soil">Admin Only</span></div>
          <form id="add-t-form" class="stack-sm">
            <div class="grid-3">
              <div class="field"><label>Full Name *</label><input id="t-name" class="input" required /></div>
              <div class="field"><label>Short Code *</label><input id="t-code" class="input mono" required maxlength="6" /></div>
              <div class="field"><label>Post *</label><select id="t-post" class="select">${state.posts.filter((p) => !p.is_super_admin).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}</select></div>
            </div>
            <div class="grid-3">
              <div class="field"><label>Subjects (comma-separated) *</label><input id="t-subs" class="input" required placeholder="Mathematics, Physical Science" /></div>
              <div class="field"><label>Max Periods / Wk</label><input id="t-max" class="input" type="number" min="1" max="42" value="28" /></div>
              <div class="field"><label>Phone</label><input id="t-phone" class="input mono" /></div>
            </div>
            <div class="grid-3">
              <div class="field"><label>Login Username *</label><input id="t-user" class="input mono" required minlength="3" /></div>
              <div class="field"><label>Password (min 8 chars) *</label><input id="t-pass" class="input" type="password" required minlength="8" /></div>
              <div class="field"><label>Photo (Optional)</label><input id="t-photo" class="input" type="file" accept="image/png,image/jpeg,image/webp" style="padding-top:9px;" /></div>
            </div>
            <div>${splitCta('Save Teacher & Account', 'soil', 'type="submit"')}</div>
          </form>
        </div>

        <div class="surface surface-moss stack-sm">
          <div class="row-between"><h2 style="font-size:19px;font-weight:600;">All User Accounts Control (Includes HM &amp; TIC)</h2><span class="chip chip--terracotta">Admin Only</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Name</th><th>Username</th><th>Post</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead>
              <tbody>
                ${state.users.map((u) => `
                  <tr>
                    <td><strong>${esc(u.full_name)}</strong></td>
                    <td class="mono">${esc(u.username)}</td>
                    <td><span class="chip ${u.is_super_admin ? 'chip--chartreuse' : 'chip--lilac'}">${esc(u.post_name)}</span></td>
                    <td><span class="chip ${u.is_active ? 'chip--chartreuse' : 'chip--oxblood'}">${u.is_active ? 'Active' : 'Archived'}</span></td>
                    <td class="mono" style="font-size:11px;">${esc(u.last_login_at || 'Never')}</td>
                    <td>
                      <div class="row-wrap">
                        <button type="button" class="btn btn--sm btn--outline" data-u-edit="${u.id}" data-uname="${esc(u.username)}" data-fname="${esc(u.full_name)}">Edit</button>
                        <button type="button" class="btn btn--sm btn--outline" data-u-pw="${u.id}" data-uname="${esc(u.username)}">Reset PW</button>
                        ${!u.is_super_admin ? `<button type="button" class="btn btn--sm btn--outline" data-u-post="${u.id}">Change Post</button>` : ''}
                        ${!u.is_super_admin ? (u.is_active
                          ? `<button type="button" class="btn btn--sm btn--oxblood" data-u-arch="${u.id}" data-uname="${esc(u.username)}">Remove</button>`
                          : `<button type="button" class="btn btn--sm btn--chartreuse" data-u-restore="${u.id}" data-uname="${esc(u.username)}">Restore</button>`) : ''}
                      </div>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}`;

    const pf = document.getElementById('add-post-form');
    if (pf) pf.onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/posts', { method: 'POST', body: JSON.stringify({ name: document.getElementById('np-name').value.trim() }) }); await loadWorkspaceData(); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
    };
    main.querySelectorAll('[data-del-post]').forEach((b) => {
      b.onclick = async () => {
        if (!window.confirm('Archive this post?')) return;
        try { await api(`/api/posts/${b.dataset.delPost}`, { method: 'DELETE' }); await loadWorkspaceData(); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      };
    });
    const tf = document.getElementById('add-t-form');
    if (tf) tf.onsubmit = async (e) => {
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
      const ph = document.getElementById('t-photo').files[0]; if (ph) fd.append('photo', ph);
      try { await api('/api/teachers', { method: 'POST', body: fd }); await loadWorkspaceData(); toast('Saved teacher & login account!', 'ok'); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
    };
    main.querySelectorAll('[data-u-edit]').forEach((b) => {
      b.onclick = () => {
        openModal({
          title: `Edit Account: ${b.dataset.uname}`,
          fields: [
            { name: 'full_name', label: 'Full Name *', value: b.dataset.fname, required: true },
            { name: 'username', label: 'Login Username (min 3 chars) *', value: b.dataset.uname, mono: true, required: true, minLength: 3 },
          ],
          submitLabel: 'Save Changes',
          onSubmit: async (vals) => {
            await api(`/api/users/${b.dataset.uEdit}`, { method: 'PATCH', body: JSON.stringify({ full_name: vals.full_name.trim(), username: vals.username.trim() }) });
            await loadWorkspaceData(); toast('Account details updated.', 'ok'); renderTeachers(main);
          },
        });
      };
    });
    main.querySelectorAll('[data-u-pw]').forEach((b) => {
      b.onclick = () => {
        openModal({
          title: `Reset Password: ${b.dataset.uname}`,
          description: 'Old device sessions for this user are signed out immediately.',
          fields: [
            { name: 'pw1', label: 'New Password (min 8 chars) *', type: 'password', required: true, minLength: 8 },
            { name: 'pw2', label: 'Confirm Password *', type: 'password', required: true, minLength: 8 },
          ],
          submitLabel: 'Update Password',
          onSubmit: async (vals) => {
            if (vals.pw1 !== vals.pw2) throw new Error('Passwords do not match.');
            await api(`/api/users/${b.dataset.uPw}`, { method: 'PATCH', body: JSON.stringify({ new_password: vals.pw1 }) });
            toast('Password updated & old device signed out.', 'ok');
          },
        });
      };
    });
    main.querySelectorAll('[data-u-post]').forEach((b) => {
      b.onclick = () => {
        const opts = state.posts.filter((p) => !p.is_super_admin).map((p) => ({ value: p.name, label: p.name }));
        openModal({
          title: 'Change User Post',
          fields: [{ name: 'post_name', label: 'New Post *', type: 'select', options: opts, required: true }],
          submitLabel: 'Update Post',
          onSubmit: async (vals) => {
            await api(`/api/users/${b.dataset.uPost}`, { method: 'PATCH', body: JSON.stringify({ post_name: vals.post_name }) });
            await loadWorkspaceData(); toast('Post updated.', 'ok'); renderTeachers(main);
          },
        });
      };
    });
    main.querySelectorAll('[data-u-restore]').forEach((b) => {
      b.onclick = async () => {
        try { await api(`/api/users/${b.dataset.uRestore}`, { method: 'PATCH', body: JSON.stringify({ is_active: true }) }); await loadWorkspaceData(); toast(`Restored ${b.dataset.uname}.`, 'ok'); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      };
    });
    main.querySelectorAll('[data-u-arch]').forEach((b) => {
      b.onclick = async () => {
        if (!window.confirm(`Safe-archive ${b.dataset.uname}? Login is disabled immediately; history stays preserved forever.`)) return;
        try { await api(`/api/users/${b.dataset.uArch}`, { method: 'DELETE' }); await loadWorkspaceData(); toast('Account archived safely.', 'ok'); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      };
    });
  }

  // ==========================================================================
  // VIEW 4: CLASSES, SECTIONS (1 CT per section), STUDENTS, REMARKS & PROMOTION
  // ==========================================================================
  function renderStudents(main) {
    const filtered = state.selectedClassFilter
      ? state.students.filter((s) => String(s.class_id) === String(state.selectedClassFilter))
      : state.students;

    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between"><h1 style="font-size:22px;font-weight:600;color:var(--paper);">Classes &amp; Sections (1 CT per Section)</h1><span class="chip chip--lilac">${state.classes.length} sections</span></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Class-Section</th><th>Room</th><th>Class Teacher (CT)</th><th>Next Class (Promotion)</th><th>Students</th></tr></thead>
            <tbody>
              ${state.classes.length === 0 ? '<tr><td colspan="5" style="color:var(--bone-soft);">No classes yet.</td></tr>' : state.classes.map((c) => `
                <tr>
                  <td><strong>${esc(c.class_name)}-${esc(c.section)}</strong></td>
                  <td class="mono">${esc(c.room_no || '—')}</td>
                  <td>${c.class_teacher_name ? `<span class="chip chip--chartreuse">${esc(c.class_teacher_name)} (${esc(c.class_teacher_code)})</span>` : '<span class="chip chip--oxblood">Unassigned</span>'}</td>
                  <td><span class="chip chip--sand">${esc(c.next_class_label || 'Passed Out')}</span></td>
                  <td class="tabular">${c.student_count}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${isHead() ? `
          <form id="cls-form" class="grid-4" style="padding-top:8px;">
            <div class="field"><label>Class Name *</label><input id="c-name" class="input" required placeholder="Class V" /></div>
            <div class="field"><label>Section *</label><input id="c-sec" class="input" value="A" required maxlength="3" /></div>
            <div class="field"><label>Class Teacher (CT)</label><select id="c-ct" class="select"><option value="">-- Select CT --</option>${state.teachers.map((t) => `<option value="${t.id}">${esc(t.name)} (${esc(t.short_code)})</option>`).join('')}</select></div>
            <div class="field"><label>Next Class (Q10)</label><select id="c-next-sel" class="select"><option value="Passed Out">Passed Out</option>${state.classes.map((c) => { const lbl = `${c.class_name}-${c.section}`; return `<option value="${esc(lbl)}">${esc(lbl)}</option>`; }).join('')}<option value="__custom__">Custom / Stream...</option></select><input id="c-next-custom" class="input" style="margin-top:6px;display:none;" placeholder="e.g., Class VI-A or Class XII-Sci-A" /></div>
            <div class="field"><label>Room No</label><input id="c-room" class="input" placeholder="Room 101" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Save Section', 'chartreuse', 'type="submit"')}</div>
          </form>` : ''}
      </div>

      <div class="surface surface-paper stack-sm">
        <div class="row-between">
          <h2 style="font-size:20px;font-weight:700;color:var(--soil);">Students Directory, Remarks &amp; Promotion</h2>
          <select id="stu-cls-filter" class="select" style="max-width:220px;height:36px;">
            <option value="">All Classes &amp; Sections</option>
            ${state.classes.map((c) => `<option value="${c.id}" ${String(state.selectedClassFilter) === String(c.id) ? 'selected' : ''}>${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}
          </select>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Roll</th><th>Name</th><th>Section</th><th>Banglar Shiksha</th><th>Guardian Phone</th><th>Promotion (CT Pick)</th><th>Remarks</th></tr></thead>
            <tbody>
              ${filtered.length === 0 ? '<tr><td colspan="7">No students added yet.</td></tr>' : filtered.map((s) => {
                const canDecide = isHead() || isCTOf(s.class_id);
                return `
                  <tr>
                    <td class="tabular"><strong>${s.roll_no}</strong></td>
                    <td><strong>${esc(s.name)}</strong></td>
                    <td><span class="chip chip--soil">${esc(s.class_name)}-${esc(s.section)}</span></td>
                    <td class="mono" style="font-size:12px;">${esc(s.banglar_shiksha_id || '—')}</td>
                    <td class="mono" style="font-size:12px;">${s.guardian_phone ? esc(s.guardian_phone) : '<span style="opacity:0.45;">Hidden</span>'}</td>
                    <td>
                      <select class="select" style="height:32px;font-size:12px;width:auto;" data-promo="${s.id}" ${canDecide ? '' : 'disabled'}>
                        ${['Pending', 'Promote', 'Retain', 'Passed Out'].map((d) => `<option value="${d}" ${s.promotion_decision === d ? 'selected' : ''}>${d}</option>`).join('')}
                      </select>
                    </td>
                    <td><button type="button" class="btn btn--sm btn--outline-dark" data-remarks="${s.id}" data-rname="${esc(s.name)}" data-rcid="${s.class_id}">View / Add</button></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${isHead() ? `
          <form id="stu-form" class="grid-4" style="border-top:1px solid var(--soil-stroke);padding-top:12px;">
            <div class="field"><label>Section *</label><select id="s-cls" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Roll No *</label><input id="s-roll" class="input" type="number" min="1" required /></div>
            <div class="field"><label>Student Name *</label><input id="s-name" class="input" required /></div>
            <div class="field"><label>Banglar Shiksha ID</label><input id="s-bsid" class="input mono" /></div>
            <div class="field"><label>Guardian Phone</label><input id="s-phone" class="input mono" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Add Student', 'soil', 'type="submit"')}</div>
          </form>` : ''}
      </div>

      ${state.selectedRemarksStudent ? `
        <div class="surface surface-sand stack-sm">
          <div class="row-between">
            <strong>Remarks: ${esc(state.selectedRemarksStudent.name)}</strong>
            <button type="button" id="close-rem" class="btn btn--sm btn--outline-dark">Close</button>
          </div>
          ${state.remarksList.length === 0 ? '<p style="font-size:13px;">No remarks recorded yet.</p>' : state.remarksList.map((r) => `
            <div class="trace-item"><strong>${esc(r.author_name)} (${esc(r.author_post)})</strong> ${r.is_override ? '<span class="chip chip--terracotta">Emergency Override</span>' : ''} · <span class="mono" style="font-size:11px;">${esc(r.created_at)}</span><div>${esc(r.remark_text)}</div></div>`).join('')}
          ${(isHead() || isCTOf(state.selectedRemarksStudent.class_id)) ? `
            <form id="rem-form" class="row-wrap" style="flex-wrap:nowrap;">
              <input id="rem-txt" class="input" required placeholder="Add student remark..." />
              <button type="submit" class="btn btn--soil">Save Remark</button>
            </form>` : '<p style="font-size:12px;color:var(--soil-soft);">Read-only (only this section’s CT or Admin/HM/TIC on emergency override can add remarks).</p>'}
        </div>` : ''}`;

    document.getElementById('stu-cls-filter').onchange = (e) => { state.selectedClassFilter = e.target.value; renderStudents(main); };
    const cf = document.getElementById('cls-form');
    if (cf) {
      const nextSel = document.getElementById('c-next-sel');
      const nextCustom = document.getElementById('c-next-custom');
      const nameInp = document.getElementById('c-name');
      const secInp = document.getElementById('c-sec');
      const suggestNext = () => {
        const roman = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
        const raw = nameInp.value.trim().replace(/^class\s+/i, '').toUpperCase();
        const idx = roman.indexOf(raw);
        if (idx >= 0 && idx < 9) {
          const sug = `Class ${roman[idx + 1]}-${(secInp.value.trim() || 'A').toUpperCase()}`;
          if ([...nextSel.options].some((o) => o.value === sug)) {
            nextSel.value = sug; nextCustom.style.display = 'none';
          } else {
            nextSel.value = '__custom__'; nextCustom.style.display = 'block'; nextCustom.value = sug;
          }
        } else if (idx === 9 || idx === 11) {
          nextSel.value = 'Passed Out'; nextCustom.style.display = 'none';
        }
      };
      nameInp.onblur = suggestNext;
      nextSel.onchange = () => { nextCustom.style.display = nextSel.value === '__custom__' ? 'block' : 'none'; };
      cf.onsubmit = async (e) => {
        e.preventDefault();
        const nextVal = nextSel.value === '__custom__' ? (nextCustom.value.trim() || 'Passed Out') : nextSel.value;
        try {
          await api('/api/classes', { method: 'POST', body: JSON.stringify({ class_name: nameInp.value.trim(), section: secInp.value.trim().toUpperCase(), class_teacher_id: document.getElementById('c-ct').value || null, room_no: document.getElementById('c-room').value.trim(), next_class_label: nextVal }) });
          await loadWorkspaceData(); toast('Class/Section saved!', 'ok'); renderStudents(main);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    }
    const sf = document.getElementById('stu-form');
    if (sf) sf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api('/api/students', { method: 'POST', body: JSON.stringify({ class_id: +document.getElementById('s-cls').value, roll_no: +document.getElementById('s-roll').value, name: document.getElementById('s-name').value.trim(), banglar_shiksha_id: document.getElementById('s-bsid').value.trim(), guardian_phone: document.getElementById('s-phone').value.trim() }) });
        await loadWorkspaceData(); toast('Student added!', 'ok'); renderStudents(main);
      } catch (ex) { toast(ex.message, 'err'); }
    };
    main.querySelectorAll('[data-promo]').forEach((sel) => {
      sel.onchange = async () => {
        try { await api('/api/sessions/promotion-decision', { method: 'POST', body: JSON.stringify({ student_id: +sel.dataset.promo, decision: sel.value }) }); toast(`Updated promotion → ${sel.value}`, 'ok'); } catch (ex) { toast(ex.message, 'err'); }
      };
    });
    main.querySelectorAll('[data-remarks]').forEach((b) => {
      b.onclick = async () => {
        try {
          const res = await api(`/api/students/${b.dataset.remarks}/remarks`);
          state.selectedRemarksStudent = { id: +b.dataset.remarks, name: b.dataset.rname, class_id: +b.dataset.rcid };
          state.remarksList = res.remarks || [];
          renderStudents(main);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    });
    const cr = document.getElementById('close-rem'); if (cr) cr.onclick = () => { state.selectedRemarksStudent = null; renderStudents(main); };
    const rf = document.getElementById('rem-form');
    if (rf) rf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api(`/api/students/${state.selectedRemarksStudent.id}/remarks`, { method: 'POST', body: JSON.stringify({ remark_text: document.getElementById('rem-txt').value.trim() }) });
        const lr = await api(`/api/students/${state.selectedRemarksStudent.id}/remarks`);
        state.remarksList = lr.remarks || [];
        toast(res.is_override ? 'Saved remark (logged as Emergency Override).' : 'Remark saved.', 'ok');
        renderStudents(main);
      } catch (ex) { toast(ex.message, 'err'); }
    };
  }

  // ==========================================================================
  // VIEW 5: MANUAL FIRST ROUTINE GRID + OPERATIONS
  // ==========================================================================
  async function loadRoutineGrid(classId) {
    try {
      const res = await api(`/api/routine/grid?class_id=${classId}`);
      state.routineCells = res.cells || [];
    } catch (_) { state.routineCells = []; }
  }

  function renderOperations(main) {
    const tabs = [
      ['routine', 'Manual Routine'],
      ['proxy', 'Proxy / Sub'],
      ['attendance', 'Attendance'],
      ['marks', 'Marks & Merit'],
      ['syllabus', 'Syllabus'],
      ['exams', 'Exams & Invig'],
      ['mdm', 'Mid-Day Meal'],
      ['notice', 'Notice PDF'],
    ];
    main.innerHTML = `
      <div class="surface surface-moss stack-md">
        <div class="row-between">
          <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Routine &amp; School Operations</h1>
          <div class="seg-bar">${tabs.map(([k, l]) => `<button type="button" class="seg-btn ${state.opsTab === k ? 'is-active' : ''}" data-op="${k}">${l}</button>`).join('')}</div>
        </div>
        <div id="ops-body"></div>
        <div id="ops-dl-wrap" style="display:none;"></div>
        <pre id="ops-out" class="surface surface-sand mono" style="display:none;font-size:12px;padding:14px;overflow-x:auto;"></pre>
      </div>`;
    main.querySelectorAll('[data-op]').forEach((b) => {
      b.onclick = async () => {
        state.opsTab = b.dataset.op;
        if (state.opsTab === 'routine' && state.routineClassId) await loadRoutineGrid(state.routineClassId);
        renderOperations(main);
        bindFieldLabels(main);
      };
    });

    const body = document.getElementById('ops-body');
    const out = document.getElementById('ops-out');
    const dlWrap = document.getElementById('ops-dl-wrap');
    const showOut = (d) => {
      out.style.display = 'block';
      out.textContent = JSON.stringify(d, null, 2);
      if (d && (d.status === 'error' || d.status === 'infeasible')) {
        toast(d.error || 'Operation failed.', 'err');
      }
      const pdfName = (d && d.filename) || (d && d.substitution_slip_pdf);
      if (pdfName) {
        if (!state.sessionPdfs.includes(pdfName)) state.sessionPdfs.unshift(pdfName);
        dlWrap.style.display = 'block';
        dlWrap.innerHTML = splitCta(`Download ${pdfName}`, 'chartreuse', `type="button" id="ops-dl-btn"`);
        document.getElementById('ops-dl-btn').onclick = () => downloadPdf(pdfName);
      } else {
        dlWrap.style.display = 'none';
      }
    };

    if (state.opsTab === 'routine') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes/sections and teachers first, then build your first routine by hand here.</p>'; return; }
      const map = {};
      state.routineCells.forEach((c) => { map[`${c.day_of_week}-${c.period_no}`] = c; });
      body.innerHTML = `
        <div class="stack-sm">
          <div class="row-between">
            <select id="rg-cls" class="select" style="max-width:220px;">${state.classes.map((c) => `<option value="${c.id}" ${Number(state.routineClassId) === c.id ? 'selected' : ''}>${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select>
            <span class="chip chip--chartreuse">Manual Build · Live Clash Guard</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Day</th>${[1,2,3,4,5,6,7,8].map((p) => `<th>P${p}</th>`).join('')}</tr></thead>
              <tbody>
                ${DAYS_GRID.map((d) => {
                  const maxP = d === 'Sat' ? 4 : 8;
                  return `<tr><td><strong>${d}</strong></td>${[1,2,3,4,5,6,7,8].map((p) => {
                    if (p > maxP) return '<td style="opacity:0.35;">—</td>';
                    const cell = map[`${d}-${p}`];
                    return `<td><button type="button" class="btn btn--sm btn--outline" style="width:100%;font-size:10.5px;" data-cell="${d}|${p}" ${isHead() ? '' : 'disabled'}>${cell ? `${esc(cell.subject)} (${esc(cell.short_code)})` : '+ Set'}</button></td>`;
                  }).join('')}</tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${isHead() ? `
            <form id="rt-pdf-f" class="row-wrap" style="border-top:1px solid var(--hairline);padding-top:12px;">
              <select id="rt-pdf-type" class="select" style="max-width:150px;height:36px;"><option value="class">Class PDF</option><option value="teacher">Teacher PDF</option></select>
              <select id="rt-pdf-val" class="select" style="max-width:260px;height:36px;">${state.classes.map((c) => `<option value="${esc(c.class_name)}-${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select>
              ${splitCta('Export Routine PDF', 'paper', 'type="submit"')}
            </form>` : ''}
        </div>`;
      const rtType = document.getElementById('rt-pdf-type');
      const rtVal = document.getElementById('rt-pdf-val');
      if (rtType && rtVal) {
        rtType.onchange = () => {
          rtVal.innerHTML = rtType.value === 'class'
            ? state.classes.map((c) => `<option value="${esc(c.class_name)}-${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')
            : state.teachers.map((t) => `<option value="${esc(t.short_code)}">${esc(t.name)} (${esc(t.short_code)})</option>`).join('');
        };
        document.getElementById('rt-pdf-f').onsubmit = async (e) => {
          e.preventDefault();
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_routine_pdf', args: { filter_type: rtType.value, filter_value: rtVal.value } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        };
      }
      document.getElementById('rg-cls').onchange = async (e) => { state.routineClassId = +e.target.value; await loadRoutineGrid(state.routineClassId); renderOperations(main); };
      main.querySelectorAll('[data-cell]').forEach((b) => {
        b.onclick = () => {
          const [day, pno] = b.dataset.cell.split('|');
          const cur = map[`${day}-${pno}`];
          const tOpts = state.teachers.map((t) => ({ value: t.id, label: `${t.name} (${t.short_code}) — ${(t.subjects || []).join(', ')}` }));
          if (!tOpts.length) { toast('Add teachers first under Posts & Teachers.', 'err'); return; }
          openModal({
            title: `Set ${day} Period ${pno}`,
            description: 'Any non-Admin teacher can be assigned (live clash check runs automatically).',
            fields: [
              { name: 'subject', label: 'Subject *', value: cur ? cur.subject : '', placeholder: 'e.g., Mathematics', required: true },
              { name: 'teacher_id', label: 'Teacher *', type: 'select', value: cur ? cur.teacher_id : tOpts[0].value, options: tOpts, required: true },
            ],
            submitLabel: 'Save Slot',
            secondaryLabel: cur ? 'Clear Slot' : '',
            onSecondary: cur ? async () => {
              await api('/api/routine/cell', { method: 'POST', body: JSON.stringify({ class_id: state.routineClassId, day_of_week: day, period_no: +pno, subject: '', teacher_id: null }) });
              await loadRoutineGrid(state.routineClassId); toast('Cleared routine cell.', 'ok'); renderOperations(main);
            } : null,
            onSubmit: async (vals) => {
              await api('/api/routine/cell', { method: 'POST', body: JSON.stringify({ class_id: state.routineClassId, day_of_week: day, period_no: +pno, subject: vals.subject.trim(), teacher_id: +vals.teacher_id }) });
              await loadRoutineGrid(state.routineClassId); toast('Saved routine cell!', 'ok'); renderOperations(main);
            },
          });
        };
      });
    } else if (state.opsTab === 'proxy') {
      if (!state.teachers.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add teachers first under Posts &amp; Teachers.</p>'; return; }
      body.innerHTML = `
        <form id="px-f" class="grid-3">
          <div class="field"><label>Absent Teacher</label><select id="px-t" class="select">${state.teachers.map((t) => `<option value="${esc(t.short_code)}">${esc(t.name)} (${esc(t.short_code)})</option>`).join('')}</select></div>
          <div class="field"><label>Date</label><input id="px-d" class="input" type="date" value="${todayIstIso()}" /></div>
          <div class="field"><label>Leave Type</label><select id="px-l" class="select"><option value="CL">CL</option><option value="ML">ML</option><option value="Duty">Duty</option></select></div>
          <div>${splitCta('Find Proxies & Slip PDF', 'chartreuse', 'type="submit"')}</div>
        </form>`;
      document.getElementById('px-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'mark_teacher_absent_and_find_proxies', args: { teacher_name: document.getElementById('px-t').value, date: document.getElementById('px-d').value, leave_status: document.getElementById('px-l').value } }) });
          showOut(res); await loadWorkspaceData();
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'attendance') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes &amp; students first under Classes &amp; Students.</p>'; return; }
      const todayIso = todayIstIso();
      const monthAgoIso = todayIstIso(-30);
      body.innerHTML = `
        <div class="stack-md">
          <form id="att-f" class="grid-4">
            <div class="field"><label>Section</label><select id="at-cid" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Date</label><input id="at-d" class="input" type="date" value="${todayIso}" /></div>
            <div class="field"><label>Absent Rolls</label><input id="at-r" class="input" placeholder="e.g., 2, 5" /></div>
            <div class="field"><label>Late Rolls (Optional)</label><input id="at-lr" class="input" placeholder="e.g., 7" /></div>
            <div>${splitCta('Save Attendance', 'chartreuse', 'type="submit"')}</div>
          </form>
          <form id="att-rep-f" class="grid-4" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Report Section (CT / Head)</label><select id="ar-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Start Date</label><input id="ar-s" class="input" type="date" value="${monthAgoIso}" /></div>
            <div class="field"><label>End Date</label><input id="ar-e" class="input" type="date" value="${todayIso}" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Attendance Report (<75%)', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;
      document.getElementById('att-f').onsubmit = async (e) => {
        e.preventDefault();
        const parseR = (id) => document.getElementById(id).value.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => !isNaN(n));
        try {
          const res = await api('/api/attendance/mark', { method: 'POST', body: JSON.stringify({ class_id: +document.getElementById('at-cid').value, date: document.getElementById('at-d').value, absent_rolls: parseR('at-r'), late_rolls: parseR('at-lr') }) });
          showOut(res); toast(res.is_override ? 'Saved (Emergency Override logged).' : 'Attendance saved!', 'ok');
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('att-rep-f').onsubmit = async (e) => {
        e.preventDefault();
        const [cn, sec] = document.getElementById('ar-cls').value.split('|');
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_attendance_report', args: { class_name: cn, section: sec, start_date: document.getElementById('ar-s').value, end_date: document.getElementById('ar-e').value } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'marks') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes &amp; students first under Classes &amp; Students.</p>'; return; }
      const eligibleStudents = state.students.filter((s) => isHead() || isCTOf(s.class_id));
      body.innerHTML = `
        <div class="stack-md">
          <div class="grid-2">
            <form id="mk-f" class="stack-sm">
              <strong>Record Marks (Subject Teachers / Heads)</strong>
              <div class="grid-2">
                <div class="field"><label>Exam Name</label><input id="mk-ex" class="input" required placeholder="1st Summative" /></div>
                <div class="field"><label>Section</label><select id="mk-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
              </div>
              <div class="grid-2">
                <div class="field"><label>Subject</label><input id="mk-sub" class="input" required placeholder="Mathematics" /></div>
                <div class="field"><label>Full Marks</label><input id="mk-fm" class="input" type="number" min="1" value="100" /></div>
              </div>
              <div class="field"><label>Marks JSON (roll: marks)</label><input id="mk-json" class="input mono" required placeholder='{"1": 88, "2": 74}' /></div>
              <div>${splitCta('Save Marks', 'chartreuse', 'type="submit"')}</div>
            </form>
            <div class="stack-md">
              <form id="ml-f" class="stack-sm">
                <strong>Generate WBBSE Merit List (CT / Head)</strong>
                <div class="field"><label>Exam Name</label><input id="ml-ex" class="input" required placeholder="1st Summative" /></div>
                <div class="field"><label>Section</label><select id="ml-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
                <div>${splitCta('Compute Merit List', 'paper', 'type="submit"')}</div>
              </form>
              <form id="rc-f" class="stack-sm" style="border-top:1px solid var(--hairline);padding-top:12px;">
                <strong>Export Report Card PDF (CT / Head)</strong>
                ${eligibleStudents.length ? `
                  <div class="field"><label>Student</label><select id="rc-stu" class="select">${eligibleStudents.map((s) => `<option value="${s.id}">${esc(s.class_name)}-${esc(s.section)} #${s.roll_no} · ${esc(s.name)}</option>`).join('')}</select></div>
                  <div class="field"><label>Exam Name</label><input id="rc-ex" class="input" required placeholder="1st Summative" /></div>
                  <div>${splitCta('Export Report Card PDF', 'chartreuse', 'type="submit"')}</div>
                ` : '<p style="font-size:12.5px;color:var(--bone-soft);">No eligible students (restricted to Admin/HM/TIC and your own CT section).</p>'}
              </form>
            </div>
          </div>
        </div>`;
      document.getElementById('mk-f').onsubmit = async (e) => {
        e.preventDefault();
        const [cn, sec] = document.getElementById('mk-cls').value.split('|');
        try {
          const md = JSON.parse(document.getElementById('mk-json').value);
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'record_marks', args: { exam_name: document.getElementById('mk-ex').value.trim(), class_name: cn, section: sec, subject: document.getElementById('mk-sub').value.trim(), marks_dict: md, full_marks: +document.getElementById('mk-fm').value } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('ml-f').onsubmit = async (e) => {
        e.preventDefault();
        const [cn, sec] = document.getElementById('ml-cls').value.split('|');
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'generate_merit_list', args: { exam_name: document.getElementById('ml-ex').value.trim(), class_name: cn, section: sec } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
      const rcf = document.getElementById('rc-f');
      if (rcf && eligibleStudents.length) rcf.onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_report_card_pdf', args: { student_id: +document.getElementById('rc-stu').value, exam_name: document.getElementById('rc-ex').value.trim() } }) });
          showOut(res); await loadWorkspaceData();
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'syllabus') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes &amp; sections first under Classes &amp; Students.</p>'; return; }
      body.innerHTML = `
        <div class="stack-md">
          <form id="sy-f" class="grid-4">
            <div class="field"><label>Section</label><select id="sy-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Subject</label><input id="sy-sub" class="input" required placeholder="Mathematics" /></div>
            <div class="field"><label>Chapter</label><input id="sy-ch" class="input" required placeholder="Chapter 1" /></div>
            <div class="field"><label>Status</label><select id="sy-st" class="select"><option>Pending</option><option>In-Progress</option><option>Completed</option></select></div>
            <div>${splitCta('Update Syllabus', 'chartreuse', 'type="submit"')}</div>
          </form>
          <form id="sy-sum-f" class="grid-3" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Filter Section (Optional)</label><select id="ss-cls" class="select"><option value="">All Accessible</option>${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Filter Subject (Optional)</label><input id="ss-sub" class="input" placeholder="e.g., Mathematics" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('View Syllabus Summary', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;
      document.getElementById('sy-f').onsubmit = async (e) => {
        e.preventDefault();
        const [cn, sec] = document.getElementById('sy-cls').value.split('|');
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'update_syllabus_progress', args: { class_name: cn, section: sec, subject: document.getElementById('sy-sub').value.trim(), chapter_name: document.getElementById('sy-ch').value.trim(), status: document.getElementById('sy-st').value } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('sy-sum-f').onsubmit = async (e) => {
        e.preventDefault();
        const rawCls = document.getElementById('ss-cls').value;
        const [cn, sec] = rawCls ? rawCls.split('|') : ['', ''];
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_syllabus_summary', args: { class_name: cn, section: sec, subject: document.getElementById('ss-sub').value.trim() } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'exams') {
      const todayIso = todayIstIso();
      body.innerHTML = `
        <div class="stack-md">
          <form id="ex-add-f" class="stack-sm">
            <strong>Create / Update Exam Schedule (Exam Secretary / Heads)</strong>
            ${state.classes.length ? `
              <div class="grid-4">
                <div class="field"><label>Exam Name *</label><input id="ea-n" class="input" required placeholder="1st Summative" /></div>
                <div class="field"><label>Section *</label><select id="ea-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
                <div class="field"><label>Subject *</label><input id="ea-sub" class="input" required placeholder="Mathematics" /></div>
                <div class="field"><label>Exam Date *</label><input id="ea-d" class="input" type="date" required value="${todayIso}" /></div>
              </div>
              <div class="grid-4">
                <div class="field"><label>Start Time</label><input id="ea-st" class="input mono" value="11:00" placeholder="11:00" /></div>
                <div class="field"><label>End Time</label><input id="ea-et" class="input mono" value="12:30" placeholder="12:30" /></div>
                <div class="field"><label>Room No</label><input id="ea-rm" class="input" placeholder="Room 101" /></div>
                <div class="field" style="justify-content:flex-end;">${splitCta('Save Exam Paper', 'chartreuse', 'type="submit"')}</div>
              </div>
            ` : '<p style="color:var(--bone-soft);">Add classes &amp; sections first under Classes &amp; Students.</p>'}
          </form>
          <div class="grid-2" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <form id="ex-f" class="stack-sm">
              <strong>Allot Invigilators (Exam Secretary / Heads)</strong>
              <div class="field"><label>Exam Name</label><input id="ex-n" class="input" required placeholder="1st Summative" /></div>
              <div class="field"><label>Teachers per Room</label><input id="ex-tpr" class="input" type="number" min="1" max="5" value="2" /></div>
              <div>${splitCta('Allot Invigilators', 'chartreuse', 'type="submit"')}</div>
            </form>
            <form id="ex-pdf-f" class="stack-sm">
              <strong>Export Invigilation Roster PDF (Exam Sec / Heads)</strong>
              <div class="field"><label>Exam Name</label><input id="ex-pn" class="input" required placeholder="1st Summative" /></div>
              <div>${splitCta('Export Roster PDF', 'paper', 'type="submit"')}</div>
            </form>
          </div>
        </div>`;
      const eaf = document.getElementById('ex-add-f');
      if (eaf && state.classes.length) eaf.onsubmit = async (e) => {
        e.preventDefault();
        const [cn, sec] = document.getElementById('ea-cls').value.split('|');
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'create_exam_schedule', args: { exam_name: document.getElementById('ea-n').value.trim(), schedule_list: [{ class_name: cn, section: sec, subject: document.getElementById('ea-sub').value.trim(), exam_date: document.getElementById('ea-d').value, start_time: document.getElementById('ea-st').value.trim() || '11:00', end_time: document.getElementById('ea-et').value.trim() || '12:30', room_no: document.getElementById('ea-rm').value.trim() }] } }) });
          showOut(res); await loadWorkspaceData();
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('ex-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'allot_invigilators', args: { exam_name: document.getElementById('ex-n').value.trim(), teachers_per_room: +document.getElementById('ex-tpr').value } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('ex-pdf-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_invigilation_roster_pdf', args: { exam_name: document.getElementById('ex-pn').value.trim() } }) });
          showOut(res); await loadWorkspaceData();
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'mdm') {
      const now = new Date();
      body.innerHTML = `
        <div class="stack-md">
          <form id="mdm-f" class="grid-4">
            <div class="field"><label>Date</label><input id="m-d" class="input" type="date" value="${todayIstIso()}" /></div>
            <div class="field"><label>Primary (I–V)</label><input id="m-p" class="input" type="number" min="0" value="0" /></div>
            <div class="field"><label>Upper Primary (VI–VIII)</label><input id="m-u" class="input" type="number" min="0" value="0" /></div>
            <div class="field"><label>Menu</label><input id="m-m" class="input" required placeholder="Rice, Dal, Egg Curry" /></div>
            <div>${splitCta('Log MDM', 'chartreuse', 'type="submit"')}</div>
          </form>
          <form id="mdm-sum-f" class="grid-3" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Month (1–12)</label><input id="ms-m" class="input" type="number" min="1" max="12" value="${now.getMonth() + 1}" required /></div>
            <div class="field"><label>Year</label><input id="ms-y" class="input" type="number" min="2020" max="2099" value="${now.getFullYear()}" required /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Monthly MDM Summary', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;
      document.getElementById('mdm-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'log_mid_day_meal', args: { date: document.getElementById('m-d').value, primary_count: +document.getElementById('m-p').value, upper_primary_count: +document.getElementById('m-u').value, menu: document.getElementById('m-m').value.trim() } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
      document.getElementById('mdm-sum-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_monthly_mdm_summary', args: { month: +document.getElementById('ms-m').value, year: +document.getElementById('ms-y').value } }) });
          showOut(res);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    } else if (state.opsTab === 'notice') {
      body.innerHTML = `
        <form id="nt-f" class="stack-sm">
          <div class="grid-3">
            <div class="field"><label>Title (English / Bengali)</label><input id="n-t" class="input" required /></div>
            <div class="field"><label>Notice No</label><input id="n-no" class="input mono" required /></div>
            <div class="field"><label>Date</label><input id="n-d" class="input" type="date" value="${todayIstIso()}" /></div>
          </div>
          <div class="field"><label>Body</label><textarea id="n-b" class="textarea" required></textarea></div>
          <div>${splitCta('Export Notice PDF', 'chartreuse', 'type="submit"')}</div>
        </form>`;
      document.getElementById('nt-f').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_notice_pdf', args: { title: document.getElementById('n-t').value.trim(), notice_no: document.getElementById('n-no').value.trim(), date: document.getElementById('n-d').value, body_text: document.getElementById('n-b').value.trim() } }) });
          showOut(res); await loadWorkspaceData();
        } catch (ex) { toast(ex.message, 'err'); }
      };
    }
  }

  // ==========================================================================
  // VIEW 6: PDF ARCHIVE
  // ==========================================================================
  function renderPdfs(main) {
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between"><h1 style="font-size:22px;font-weight:600;color:var(--paper);">PDF Archive (Session ${esc(state.currentSession)})</h1><button type="button" id="pdf-ref" class="btn btn--sm btn--chartreuse">Refresh</button></div>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>Filename</th><th>Size</th><th>Modified</th><th>Download</th></tr></thead><tbody>
          ${state.pdfs.length === 0 ? '<tr><td colspan="4" style="color:var(--bone-soft);">No PDFs yet.</td></tr>' : state.pdfs.map((p) => `<tr><td class="mono">${esc(p.filename)}</td><td>${esc(p.size_kb)} KB</td><td class="mono">${esc(p.modified)}</td><td><button type="button" class="btn btn--sm btn--chartreuse" data-dl="${esc(p.filename)}">Download</button></td></tr>`).join('')}
        </tbody></table></div>
      </div>`;
    document.getElementById('pdf-ref').onclick = async () => { await loadWorkspaceData(); renderPdfs(main); };
    main.querySelectorAll('[data-dl]').forEach((b) => { b.onclick = () => downloadPdf(b.dataset.dl); });
  }

  // ==========================================================================
  // VIEW 7: SESSIONS & READ-ONLY ARCHIVES (Admin / HM / TIC ONLY, Q3/Q10/Q14!)
  // ==========================================================================
  function renderSessions(main) {
    main.innerHTML = `
      ${isSuperAdmin() ? `
        <div class="surface surface-terracotta stack-sm">
          <div><h2 style="font-size:20px;font-weight:700;">Complete Session &amp; Start New Year Folder</h2><p style="font-size:13px;">Freezes <strong>${esc(state.currentSession)}</strong> untouched on Google Drive and creates a brand new Drive folder carrying over Posts, Accounts, Teachers, Classes &amp; CT-picked promoted/retained students. <strong>Blocked until 0 students remain Pending.</strong></p></div>
          ${state.pendingPromotionCount > 0 ? `<div class="notice-box">${state.pendingPromotionCount} student(s) are still marked <strong>Pending</strong>. Complete all CT promotion picks under Classes &amp; Students before closing this session.</div>` : `<div class="notice-box notice-box--ok">All active students have promotion decisions assigned — ready to roll over!</div>`}
          <form id="comp-sess-form" class="row-wrap">
            <input id="new-sess-lbl" class="input mono" style="max-width:240px;background:var(--paper);color:var(--soil);" required placeholder="e.g., 2027 or 2027-28" ${state.pendingPromotionCount > 0 ? 'disabled' : ''} />
            ${splitCta('Complete Session', 'soil', `type="submit" ${state.pendingPromotionCount > 0 ? 'disabled' : ''}`)}
          </form>
        </div>` : ''}

      <div class="surface surface-moss stack-sm">
        <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Sessions &amp; Read-Only Archive</h1>
        <div class="row-wrap">
          <select id="arch-lbl" class="select" style="max-width:200px;">${state.sessionsMeta.map((s) => `<option value="${esc(s.label)}" ${state.archiveLabel === s.label ? 'selected' : ''}>${esc(s.label)} (${esc(s.status)})</option>`).join('')}</select>
          <select id="arch-res" class="select" style="max-width:180px;">${['students','teachers','mdm','audit','pdfs'].map((r) => `<option value="${r}" ${state.archiveResource === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}</select>
          <button type="button" id="arch-load" class="btn btn--sm btn--chartreuse">Load Read-Only Archive</button>
        </div>
        ${state.archiveRows.length
          ? (state.archiveResource === 'pdfs'
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Archived PDF</th><th>Size</th><th>Action</th></tr></thead><tbody>${state.archiveRows.map((p) => `<tr><td class="mono">${esc(p.filename)}</td><td>${esc(p.size_kb)} KB</td><td><button type="button" class="btn btn--sm btn--chartreuse" data-adl="${esc(p.filename)}">Download</button></td></tr>`).join('')}</tbody></table></div>`
              : `<pre class="surface surface-sand mono" style="font-size:11.5px;overflow-x:auto;padding:14px;">${esc(JSON.stringify(state.archiveRows.slice(0, 60), null, 2))}</pre>`)
          : '<p style="font-size:12.5px;color:var(--bone-soft);">Select a session folder and click Load Read-Only Archive.</p>'}
      </div>`;

    const cs = document.getElementById('comp-sess-form');
    if (cs) cs.onsubmit = async (e) => {
      e.preventDefault();
      const lbl = document.getElementById('new-sess-lbl').value.trim();
      if (!window.confirm(`Complete session '${state.currentSession}' and start brand new Drive folder '${lbl}'?`)) return;
      try {
        const res = await api('/api/sessions/complete', { method: 'POST', body: JSON.stringify({ new_session_label: lbl }) });
        toast(`Session → ${res.new_session}! Promoted: ${res.promoted}, Retained: ${res.retained}, Passed Out: ${res.passed_out || 0}, Unmapped kept: ${res.unmapped_kept || 0}`, 'ok');
        state.token = ''; state.user = null; sessionStorage.removeItem('wbs_token'); render();
      } catch (ex) { toast(ex.message, 'err'); }
    };
    document.getElementById('arch-load').onclick = async () => {
      state.archiveLabel = document.getElementById('arch-lbl').value;
      state.archiveResource = document.getElementById('arch-res').value;
      try {
        const res = await api(`/api/sessions/archive/${encodeURIComponent(state.archiveLabel)}/${encodeURIComponent(state.archiveResource)}`);
        state.archiveRows = res.rows || [];
        renderSessions(main);
      } catch (ex) { toast(ex.message, 'err'); }
    };
    main.querySelectorAll('[data-adl]').forEach((b) => {
      b.onclick = async () => {
        try {
          const resp = await fetch(`${BRIDGE_URL}/api/sessions/archive/${encodeURIComponent(state.archiveLabel)}/pdf/${encodeURIComponent(b.dataset.adl)}`, {
            cache: 'no-store',
            headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
          });
          if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = url; a.download = b.dataset.adl;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          toast(`Downloaded ${b.dataset.adl}`, 'ok');
        } catch (ex) { toast(ex.message, 'err'); }
      };
    });
  }

  // ==========================================================================
  // VIEW 8: SILENT AUDIT LOG (Admin / HM / TIC ONLY — Logins + Before/After!)
  // ==========================================================================
  function renderAudit(main) {
    const buildRowsHtml = (filterVal) => {
      const q = String(filterVal || '').toLowerCase();
      const rows = state.auditLogs.filter((l) => !q || `${l.actor_name} ${l.actor_post} ${l.action} ${l.target} ${l.ip_hint} ${l.device_hint}`.toLowerCase().includes(q));
      return {
        count: rows.length,
        html: rows.length ? rows.map((l) => `
          <tr>
            <td class="mono" style="font-size:11px;white-space:nowrap;">${esc(l.timestamp)}</td>
            <td><strong>${esc(l.actor_name)}</strong><div style="font-size:11px;color:var(--bone-faint);">${esc(l.actor_post)}</div></td>
            <td><span class="chip ${l.action.includes('OVERRIDE') || l.action.includes('FAILED') ? 'chip--terracotta' : 'chip--chartreuse'}">${esc(l.action)}</span></td>
            <td class="mono" style="font-size:11.5px;">${esc(l.target || '—')}</td>
            <td class="mono" style="font-size:10.5px;max-width:240px;word-break:break-word;">${esc(l.before_json)} → ${esc(l.after_json)}</td>
            <td class="mono" style="font-size:10.5px;color:var(--bone-faint);">${esc(l.ip_hint)}<br>${esc(String(l.device_hint || '').slice(0, 42))}</td>
          </tr>`).join('') : '<tr><td colspan="6" style="color:var(--bone-soft);">No matching log entries.</td></tr>',
      };
    };
    const init = buildRowsHtml(state.auditFilter);
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div><h1 style="font-size:22px;font-weight:600;color:var(--paper);">Silent Activity History (Audit Log)</h1><p style="font-size:12.5px;color:var(--bone-soft);">Every database change (before → after) and every login/failed login (IST, IP, device) — visible only to Admin, HM &amp; TIC.</p></div>
          <span id="aud-count" class="chip chip--lilac">${init.count} entries</span>
        </div>
        <div class="row-wrap">
          <label for="aud-q" style="position:absolute;left:-9999px;">Filter audit logs</label>
          <input id="aud-q" class="input" style="max-width:340px;height:36px;" placeholder="Filter by user, action, IP..." value="${esc(state.auditFilter)}" />
          <button type="button" id="aud-ref" class="btn btn--sm btn--chartreuse">Refresh</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>IST Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Before → After</th><th>IP / Device</th></tr></thead>
            <tbody id="aud-tbody">${init.html}</tbody>
          </table>
        </div>
      </div>`;
    document.getElementById('aud-q').oninput = (e) => {
      state.auditFilter = e.target.value;
      const upd = buildRowsHtml(state.auditFilter);
      const tb = document.getElementById('aud-tbody');
      const cnt = document.getElementById('aud-count');
      if (tb) tb.innerHTML = upd.html;
      if (cnt) cnt.textContent = `${upd.count} entries`;
    };
    document.getElementById('aud-ref').onclick = async () => { await loadWorkspaceData(); renderAudit(main); };
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {}); });
  }

  render();
  pollBridgeStatus();
})();
