/* The Learners Group — Student & Parent Portal (Loam o03 + 20 Themes, Persistent Login) */
(function () {
  'use strict';

  const CONFIG = window.WB_SCHOOL_CONFIG || {};
  const BRIDGE_URL = String(CONFIG.BRIDGE_URL || '').replace(/\/$/, '');
  const ARROW_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
  const ICO_CLIP = '<span class="ico ico--sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></span>';
  const ICO_USER = '<span class="ico ico--sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>';
  const ICO_CLOCK = '<span class="ico ico--sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></span>';
  const DAYS_GRID = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const SUB_COLORS = [
    { bg: 'var(--chartreuse)', fg: 'var(--soil)' },
    { bg: 'var(--terracotta)', fg: 'var(--on-terracotta, var(--soil))' },
    { bg: 'var(--lilac)', fg: 'var(--soil)' },
    { bg: 'var(--sand)', fg: 'var(--soil)' },
    { bg: 'var(--paper)', fg: 'var(--soil)' },
  ];
  const DIARY_TYPES = ['All', 'Homework', 'Classwork', 'Assignment', 'Project', 'General Diary', 'Activity'];

  // Clean up any unknown localStorage keys while preserving ONLY allowed persistent keys
  const KEEP_LS_KEYS = ['wbs_theme', 'wbs_token', 'wbs_school_code', 'wbs_st_token', 'wbs_st_school'];
  try {
    Object.keys(localStorage).forEach((k) => {
      if (!KEEP_LS_KEYS.includes(k)) localStorage.removeItem(k);
    });
  } catch (_) {}

  function readPersist(k) {
    try {
      const v = localStorage.getItem(k);
      if (v) {
        try { sessionStorage.removeItem(k); } catch (_) {}
        return v;
      }
    } catch (_) {}
    try {
      const leg = sessionStorage.getItem(k);
      if (leg) {
        try { localStorage.setItem(k, leg); } catch (_) {}
        try { sessionStorage.removeItem(k); } catch (_) {}
        return leg;
      }
    } catch (_) {}
    return '';
  }
  function writePersist(k, v) {
    try { localStorage.setItem(k, v); } catch (_) {}
    try { sessionStorage.removeItem(k); } catch (_) {}
  }
  function removePersist(k) {
    try { localStorage.removeItem(k); } catch (_) {}
    try { sessionStorage.removeItem(k); } catch (_) {}
  }

  // Register root Service Worker so direct /student/ visitors get PWA beforeinstallprompt
  if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('../sw.js', { scope: '../', updateViaCache: 'none' }).catch(() => {});
    });
  }

  const initialToken = readPersist('wbs_st_token');
  const urlSchool = normalizeCode(new URLSearchParams(window.location.search).get('school') || '');
  if (urlSchool && !initialToken) writePersist('wbs_st_school', urlSchool);

  let activeChpwClose = null;
  let drawerKeyBound = false;

  const state = {
    token: initialToken,
    schoolCode: normalizeCode(readPersist('wbs_st_school')),
    student: null,
    school: null,
    session: '',
    activeView: 'diary', // diary | lectures | chat | mdm | attendance | timetable | notices
    diaryEntries: [],
    diarySub: 'All',
    diaryType: 'All',
    diaryQuery: '',
    lectures: [],
    lectureSub: 'All',
    lectureStatus: 'all',
    lectureQuery: '',
    activeLecture: null,
    teachers: [],
    activeTeacherId: null,
    chatMessages: [],
    chatReqSeq: 0,
    navReqSeq: 0,
    bootError: '',
    mdmPhotos: [],
    attendance: null,
    timetable: [],
    notices: [],
    serverReady: false,
    wakeStage: 'Connecting to school server…',
    pollTimer: null,
    blobUrls: [],
  };

  function revokeBlobUrls() {
    while (state.blobUrls.length) {
      try { URL.revokeObjectURL(state.blobUrls.pop()); } catch (_) {}
    }
  }

  function normalizeCode(raw) {
    return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 24);
  }
  function clearStudentSessionState() {
    if (activeChpwClose) activeChpwClose(false);
    revokeBlobUrls();
    state.token = '';
    state.student = null;
    state.school = null;
    state.session = '';
    state.bootError = '';
    state.activeView = 'diary';
    state.diaryEntries = [];
    state.diarySub = 'All';
    state.diaryType = 'All';
    state.diaryQuery = '';
    state.lectures = [];
    state.lectureSub = 'All';
    state.lectureStatus = 'all';
    state.lectureQuery = '';
    state.activeLecture = null;
    if (window.WBYTPlayer) window.WBYTPlayer.destroy();
    state.teachers = [];
    state.activeTeacherId = null;
    state.chatMessages = [];
    state.chatReqSeq++;
    state.navReqSeq++;
    state.mdmPhotos = [];
    state.attendance = null;
    state.timetable = [];
    state.notices = [];
    removePersist('wbs_st_token');
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function initials(name) {
    const parts = String(name || 'T').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'T';
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }
  function subColor(name) {
    let h = 0; const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return SUB_COLORS[h % SUB_COLORS.length];
  }
  function formatDateHeading(iso) {
    try {
      const dt = new Date(`${iso}T00:00:00+05:30`);
      return dt.toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).toUpperCase();
    } catch (_) { return iso; }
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
  function splitCta(label, variant, attrs) {
    return `<button class="split-cta" data-variant="${variant || 'chartreuse'}" ${attrs || ''}><span class="split-cta__label">${esc(label)}</span><span class="split-cta__circle" aria-hidden="true">${ARROW_SVG}</span></button>`;
  }

  async function fetchWithTimeout(url, fetchOpts = {}, timeoutMs = 30000) {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
    try {
      return await fetch(url, Object.assign({}, fetchOpts, ac ? { signal: ac.signal } : {}));
    } catch (ex) {
      if (ex && ex.name === 'AbortError') {
        const err = new Error('Request timed out. Please try again.');
        err.isTimeout = true;
        throw err;
      }
      throw ex;
    } finally {
      if (t) clearTimeout(t);
    }
  }

  function handleAuthExpired() {
    clearStudentSessionState();
    toast('Session ended. Please sign in again.', 'err');
    render();
    pollServerWake();
    const err = new Error('Unauthorized');
    err.status = 401;
    return err;
  }

  async function api(path, options = {}) {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30000;
    const fetchOpts = Object.assign({}, options);
    delete fetchOpts.timeoutMs;
    const headers = Object.assign({}, fetchOpts.headers || {});
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (fetchOpts.body && !(fetchOpts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const isQuiet = path.startsWith('/api/bridge/status') || path.startsWith('/api/health');
    if (!isQuiet && window.WBLoader) window.WBLoader.show('Loading…');
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, Object.assign({ cache: 'no-store' }, fetchOpts, { headers }), timeoutMs);
    } finally {
      if (!isQuiet && window.WBLoader) window.WBLoader.hide();
    }
    if (resp.status === 401 && path !== '/api/student/auth/login' && state.token) {
      throw handleAuthExpired();
    }
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : await resp.text();
    if (!resp.ok) {
      const msg = (data && (data.detail || data.error)) || `Request failed (${resp.status})`;
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function fetchBlobUrl(path) {
    if (window.WBLoader) window.WBLoader.show('Downloading…');
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' }, 30000);
    } finally {
      if (window.WBLoader) window.WBLoader.hide();
    }
    if (resp.status === 401 && state.token) throw handleAuthExpired();
    if (!resp.ok) {
      const err = new Error('File unavailable.');
      err.status = resp.status;
      throw err;
    }
    const u = URL.createObjectURL(await resp.blob());
    state.blobUrls.push(u);
    return u;
  }

  async function downloadBlobFile(path, filename) {
    if (window.WBLoader) window.WBLoader.show('Downloading…');
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' }, 30000);
    } finally {
      if (window.WBLoader) window.WBLoader.hide();
    }
    if (resp.status === 401 && state.token) throw handleAuthExpired();
    if (!resp.ok) {
      const err = new Error('File unavailable.');
      err.status = resp.status;
      throw err;
    }
    const u = URL.createObjectURL(await resp.blob());
    const a = document.createElement('a');
    a.href = u;
    a.download = filename || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(u); } catch (_) {} }, 30000);
  }

  function wakePillHtml() {
    const dot = state.serverReady ? 'dot--ready' : 'dot--waking';
    const lbl = state.serverReady ? 'Server ready' : 'Starting school server…';
    return `<div class="wake-bar-card ${state.serverReady ? 'is-ready' : 'is-waking'}"><div class="wake-bar-row"><div class="row-wrap"><span class="dot ${dot}"></span><strong style="font-size:12px;">${esc(lbl)}</strong></div></div><div style="font-size:12px;color:var(--bone-soft);">${esc(state.wakeStage)}</div></div>`;
  }

  async function pollServerWake() {
    if (state.student && state.token) { clearTimeout(state.pollTimer); return; }
    if (document.hidden) {
      clearTimeout(state.pollTimer);
      state.pollTimer = setTimeout(pollServerWake, 15000);
      return;
    }
    try {
      const resp = await fetchWithTimeout(`${BRIDGE_URL}/api/bridge/status`, { cache: 'no-store' }, 12000);
      if (resp.ok) {
        let d = null;
        try { d = await resp.json(); } catch (_) {}
        if (d && d.colab_reachable === false) {
          state.serverReady = false;
          state.wakeStage = 'Bridge online — starting school backend (usually ~50s after idle)...';
        } else {
          state.serverReady = true;
          state.wakeStage = 'Server ready — sign in with your School Code, Student ID & Password.';
        }
      } else {
        state.serverReady = false;
        state.wakeStage = `Starting school server (HTTP ${resp.status}, usually ~50s after idle)...`;
      }
    } catch (_) {
      state.serverReady = false;
      state.wakeStage = 'Starting school server (first open after idle takes ~50s)...';
    }
    const slot = document.getElementById('st-wake-slot');
    if (slot) slot.innerHTML = wakePillHtml();
    const lb = document.getElementById('st-login-btn');
    if (lb && !state.student) lb.disabled = !state.serverReady;
    clearTimeout(state.pollTimer);
    if (!state.student) {
      state.pollTimer = setTimeout(pollServerWake, state.serverReady ? 20000 : 3000);
    }
  }

  async function loadAllData() {
    const [dRes, lRes, tRes, mRes, aRes, ttRes, nRes] = await Promise.all([
      api('/api/student/diary'),
      api('/api/student/lectures'),
      api('/api/student/teachers'),
      api('/api/student/mdm-photos'),
      api('/api/student/attendance'),
      api('/api/student/timetable'),
      api('/api/student/notices'),
    ]);
    state.diaryEntries = dRes.entries || [];
    state.lectures = lRes.lectures || [];
    state.teachers = tRes.teachers || [];
    state.mdmPhotos = mRes.photos || [];
    state.attendance = aRes;
    state.timetable = ttRes.cells || [];
    state.notices = nRes.notices || [];
    if (!state.activeTeacherId && state.teachers.length) state.activeTeacherId = state.teachers[0].id;
  }

  function render() {
    const authEl = document.getElementById('st-auth');
    const shellEl = document.getElementById('st-shell');
    if (state.student && state.token) {
      authEl.hidden = true; shellEl.hidden = false;
      renderSidebar(); renderTopbar(); renderMain();
    } else if (state.token && state.bootError) {
      shellEl.hidden = true; authEl.hidden = false;
      renderBootRetry(authEl);
    } else {
      shellEl.hidden = true; authEl.hidden = false;
      renderLogin(authEl);
    }
    if (window.WBThemes) window.WBThemes.syncTriggerButtons();
    if (window.WBPWA) window.WBPWA.syncInstallButtons();
  }

  function renderBootRetry(el) {
    el.innerHTML = `
      <div class="auth-box stack-md">
        <div class="auth-top-bar">
          <div class="brand-lockup"><img class="brand-mark" src="../icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
          <div class="auth-top-actions">
            <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
            <span class="chip chip--lilac">Student &amp; Parent Portal</span>
          </div>
        </div>
        <div id="st-wake-slot" role="status" aria-live="polite">${wakePillHtml()}</div>
        <div class="surface surface-moss stack-md">
          <div>
            <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Reconnecting to school server</h1>
            <p style="font-size:13px;color:var(--bone-soft);margin-top:4px;">Your session is still saved on this device. Retry once the server finishes starting.</p>
          </div>
          <div class="notice-box notice-box--warn" role="alert">${esc(state.bootError)}</div>
          <div class="row-wrap" style="justify-content:space-between;">
            <button type="button" id="st-boot-retry" class="btn btn--sm btn--chartreuse">Retry connection</button>
            <button type="button" id="st-boot-signout" class="btn btn--sm btn--outline">Sign in with another account</button>
          </div>
        </div>
      </div>`;
    document.getElementById('st-boot-retry').onclick = () => {
      state.bootError = '';
      boot();
    };
    document.getElementById('st-boot-signout').onclick = () => {
      clearStudentSessionState();
      render();
      pollServerWake();
    };
  }

  function renderLogin(el) {
    el.innerHTML = `
      <div class="auth-box stack-md">
        <div class="auth-top-bar">
          <div class="brand-lockup"><img class="brand-mark" src="../icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
          <div class="auth-top-actions">
            <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
            <span class="chip chip--lilac">Student &amp; Parent Portal</span>
            <button type="button" class="btn--install-sq" data-install-trigger data-install-square hidden>Add to Home</button>
          </div>
        </div>
        <div id="st-wake-slot" role="status" aria-live="polite">${wakePillHtml()}</div>
        <div class="surface surface-moss stack-md">
          <div>
            <h1 style="font-size:24px;font-weight:600;color:var(--paper);">Student Sign In</h1>
            <p style="font-size:13px;color:var(--bone-soft);margin-top:4px;">Use your <strong>School Code</strong>, <strong>Student ID</strong> &amp; password.</p>
          </div>
          <div id="st-err" class="notice-box" role="alert" hidden></div>
          <form id="st-login-form" class="stack-sm">
            <div class="field"><label for="st-sc">School Code</label><input id="st-sc" class="input mono" autocomplete="off" value="${esc(state.schoolCode)}" placeholder="LEWS" /></div>
            <div class="field"><label for="st-uid">Student ID</label><input id="st-uid" class="input mono" required autocomplete="off" placeholder="S26-0001" /></div>
            <div class="field"><label for="st-pw">Password</label><input id="st-pw" class="input" type="password" autocomplete="current-password" placeholder="learner1234" /></div>
            <div class="row-between" style="flex-wrap:wrap;gap:10px;padding-top:4px;">
              ${splitCta('Sign In', 'chartreuse', `id="st-login-btn" type="submit" ${state.serverReady ? '' : 'disabled'}`)}
              <a class="btn btn--sm btn--outline" href="../">← Back</a>
            </div>
          </form>
        </div>
      </div>`;
    document.getElementById('st-login-form').onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById('st-err'); err.hidden = true;
      const btn = document.getElementById('st-login-btn');
      btn.disabled = true;
      try {
        const sc = normalizeCode(document.getElementById('st-sc').value) || 'LEWS';
        const pw = document.getElementById('st-pw').value || 'learner1234';
        const res = await api('/api/student/auth/login', {
          method: 'POST',
          timeoutMs: 65000,
          body: JSON.stringify({
            school_code: sc,
            student_uid: document.getElementById('st-uid').value.trim().toUpperCase(),
            password: pw,
          }),
        });
        state.schoolCode = sc;
        writePersist('wbs_st_school', sc);
        state.token = res.access_token;
        writePersist('wbs_st_token', state.token);
        state.student = res.student;
        state.school = res.school;
        state.session = res.current_session || '';
        clearTimeout(state.pollTimer);
        await loadAllData();
        render();
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
      } finally { btn.disabled = false; }
    };
  }

  function renderSidebar() {
    const items = [
      ['diary', 'Class Diary (CW / HW)'],
      ['lectures', 'Lectures'],
      ['chat', 'Teacher Chat'],
      ['mdm', 'MDM Photos'],
      ['attendance', 'My Attendance'],
      ['timetable', 'Class Timetable'],
      ['notices', 'School Notices'],
    ];
    document.getElementById('st-sidebar').innerHTML = `
      <div class="stack-sm">
        <div class="brand-lockup"><img class="brand-mark brand-mark--sm" src="../icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
        <div style="font-size:12px;color:var(--bone-soft);">Student &amp; Parent Portal</div>
      </div>
      <nav class="sidebar-nav" style="margin-top:18px;">
        ${items.map(([id, lbl]) => `<button type="button" class="rail-link ${state.activeView === id ? 'is-active' : ''}" data-sview="${id}"${state.activeView === id ? ' aria-current="page"' : ''}><span>${esc(lbl)}</span></button>`).join('')}
      </nav>
      <div style="margin-top:auto;padding-top:14px;border-top:1px solid var(--hairline);" class="stack-xs">
        <button type="button" class="btn--install" data-install-trigger hidden style="width:100%;">Add to Home Screen</button>
        <button type="button" id="st-chpw-btn" class="btn btn--sm btn--chartreuse" style="width:100%;">Change Password</button>
        <button type="button" id="st-logout" class="btn btn--sm btn--outline" style="width:100%;">Sign Out</button>
      </div>`;
    document.querySelectorAll('[data-sview]').forEach((b) => {
      b.onclick = async () => {
        const view = b.dataset.sview;
        const seq = ++state.navReqSeq;
        state.activeView = view;
        setMobileDrawerOpen(false);
        render();
        try {
          if (view === 'diary') {
            const res = await api('/api/student/diary');
            if (seq !== state.navReqSeq) return;
            state.diaryEntries = res.entries || [];
          } else if (view === 'lectures') {
            const res = await api('/api/student/lectures');
            if (seq !== state.navReqSeq) return;
            state.lectures = res.lectures || [];
          } else if (view === 'chat') {
            const res = await api('/api/student/teachers');
            if (seq !== state.navReqSeq) return;
            state.teachers = res.teachers || [];
            if (!state.activeTeacherId && state.teachers.length) state.activeTeacherId = state.teachers[0].id;
            if (state.activeTeacherId) await loadChat(state.activeTeacherId);
            if (seq !== state.navReqSeq) return;
          } else if (view === 'mdm') {
            const res = await api('/api/student/mdm-photos');
            if (seq !== state.navReqSeq) return;
            state.mdmPhotos = res.photos || [];
          } else if (view === 'attendance') {
            const res = await api('/api/student/attendance');
            if (seq !== state.navReqSeq) return;
            state.attendance = res;
          } else if (view === 'timetable') {
            const res = await api('/api/student/timetable');
            if (seq !== state.navReqSeq) return;
            state.timetable = res.cells || [];
          } else if (view === 'notices') {
            const res = await api('/api/student/notices');
            if (seq !== state.navReqSeq) return;
            state.notices = res.notices || [];
          }
          if (seq === state.navReqSeq && state.token && state.student) render();
        } catch (ex) {
          if (seq !== state.navReqSeq) return;
          if (!ex || ex.status !== 401) toast(ex.message || 'Could not refresh view.', 'err');
        }
      };
    });
    document.getElementById('st-chpw-btn').onclick = () => openChangePasswordModal();
    document.getElementById('st-logout').onclick = async () => {
      try { await api('/api/student/auth/logout', { method: 'POST' }); } catch (_) {}
      clearStudentSessionState();
      render();
      pollServerWake();
    };
  }

  function setMobileDrawerOpen(open) {
    const shell = document.getElementById('st-shell');
    if (shell) shell.classList.toggle('is-mobile-open', !!open);
    const btn = document.getElementById('st-menu-btn');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function renderTopbar() {
    const st = state.student;
    const isOpen = document.getElementById('st-shell').classList.contains('is-mobile-open');
    document.getElementById('st-topbar').innerHTML = `
      <div class="topbar-left">
        <button type="button" id="st-menu-btn" class="btn btn--sm btn--outline-dark mobile-menu-btn" aria-controls="st-sidebar" aria-expanded="${isOpen ? 'true' : 'false'}">Menu</button>
        <div>
          <strong style="font-size:14.5px;color:var(--soil);">${esc((state.school && state.school.name) || 'WB School')}</strong>
          <div style="font-size:11px;color:var(--soil-soft);">Student &amp; Parent Portal · Session ${esc(state.session)}</div>
        </div>
      </div>
      <div class="topbar-right">
        <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
        <div class="st-profile-chip">
          <span class="staff-avatar" style="width:28px;height:28px;font-size:11px;border-radius:9999px;">${esc(initials(st.name))}</span>
          <span><strong>${esc(st.name)}</strong> · ${esc(st.class_name)}-${esc(st.section)} · <span class="mono">${esc(st.student_uid)}</span></span>
        </div>
      </div>`;
    document.getElementById('st-menu-btn').onclick = () => {
      const shell = document.getElementById('st-shell');
      setMobileDrawerOpen(!shell.classList.contains('is-mobile-open'));
    };
    document.getElementById('st-scrim').onclick = () => setMobileDrawerOpen(false);
    if (!drawerKeyBound) {
      drawerKeyBound = true;
      document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape') return;
        const shell = document.getElementById('st-shell');
        if (shell && shell.classList.contains('is-mobile-open')) {
          setMobileDrawerOpen(false);
          const mb = document.getElementById('st-menu-btn');
          if (mb && typeof mb.focus === 'function') mb.focus();
        }
      });
    }
  }

  async function loadChat(tid) {
    const reqId = Number(tid);
    const seq = ++state.chatReqSeq;
    state.activeTeacherId = reqId;
    try {
      const res = await api(`/api/student/chats/${reqId}`);
      if (seq !== state.chatReqSeq || state.activeTeacherId !== reqId) return false;
      state.chatMessages = res.messages || [];
      return true;
    } catch (ex) {
      if (seq !== state.chatReqSeq || state.activeTeacherId !== reqId) return false;
      if (!ex || ex.status !== 401) toast(ex.message, 'err');
      state.chatMessages = [];
      return true;
    }
  }

  function renderMain() {
    revokeBlobUrls();
    if (window.WBYTPlayer) window.WBYTPlayer.destroy();
    const main = document.getElementById('st-main');
    if (state.activeView === 'diary') renderDiary(main);
    else if (state.activeView === 'lectures') renderLectures(main);
    else if (state.activeView === 'chat') renderChat(main);
    else if (state.activeView === 'mdm') renderMdm(main);
    else if (state.activeView === 'attendance') renderAttendance(main);
    else if (state.activeView === 'timetable') renderTimetable(main);
    else renderNotices(main);
  }

  function renderDiary(main) {
    const subjects = ['All', ...Array.from(new Set(state.diaryEntries.map((e) => e.subject)))];
    const buildFeed = () => {
      const qLow = state.diaryQuery.toLowerCase();
      const filtered = state.diaryEntries.filter((e) =>
        (state.diarySub === 'All' || e.subject === state.diarySub)
        && (state.diaryType === 'All' || e.entry_type === state.diaryType)
        && (!qLow || `${e.subject} ${e.topic} ${e.subtopic} ${e.book_name} ${e.body_text}`.toLowerCase().includes(qLow))
      );
      const grouped = {};
      filtered.forEach((e) => { (grouped[e.entry_date] = grouped[e.entry_date] || []).push(e); });
      const dates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));
      const html = dates.length ? dates.map((dt) => `
          <div class="stack-xs">
            <div class="diary-date-hdr">${esc(formatDateHeading(dt))} · ${grouped[dt].length} item${grouped[dt].length === 1 ? '' : 's'}</div>
            ${grouped[dt].map((e) => { const sc = subColor(e.subject); return `
              <article class="diary-card">
                <div class="diary-badge" style="background:${sc.bg};color:${sc.fg};">${esc(initials(e.subject))}</div>
                <div class="diary-card-body">
                  <div class="row-wrap">
                    <strong style="font-size:15.5px;">${esc(e.subject)}</strong>
                    <span class="chip chip--soil">Diary</span>
                    <span class="chip ${e.entry_type === 'Homework' ? 'chip--terracotta' : 'chip--chartreuse'}">${esc(e.entry_type)}</span>
                  </div>
                  ${e.book_name ? `<div style="font-size:13px;"><strong>Book:</strong> ${esc(e.book_name)}${e.page_no ? ` · <strong>Page:</strong> ${esc(e.page_no)}` : ''}</div>` : ''}
                  ${e.topic ? `<div style="font-size:13px;"><strong>Topic:</strong> ${esc(e.topic)}${e.subtopic ? ` — ${esc(e.subtopic)}` : ''}</div>` : ''}
                  <div style="font-size:13.5px;white-space:pre-wrap;color:var(--soil);">${esc(e.body_text)}</div>
                  ${e.attachment_name ? `<div><button type="button" class="btn btn--sm btn--outline-dark" data-datt="${esc(e.attachment_name)}">${ICO_CLIP} Download attachment (${esc(e.attachment_name.slice(-14))})</button></div>` : ''}
                  <div class="diary-meta-row">
                    <span class="diary-meta-item">${ICO_USER} ${esc(e.author_name)} (${esc(e.author_post)})</span>
                    <span class="diary-meta-item mono">${ICO_CLOCK} ${esc((e.created_at_ist || '').slice(11, 16))} IST</span>
                  </div>
                </div>
              </article>`; }).join('')}
          </div>`).join('') : `<div class="surface surface-sand" style="text-align:center;color:var(--soil-soft);">No diary entries match your filter yet.</div>`;
      return { count: filtered.length, html };
    };
    const bindAttachments = (root) => {
      root.querySelectorAll('[data-datt]').forEach((b) => {
        b.onclick = async () => {
          try { await downloadBlobFile(`/api/student/diary/attachment/${encodeURIComponent(b.dataset.datt)}`, b.dataset.datt); }
          catch (ex) { toast(ex.message, 'err'); }
        };
      });
    };
    const init = buildFeed();

    main.innerHTML = `
      <div class="stack-md">
        <div class="surface surface-moss stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:10px;">
            <div>
              <h1 style="font-size:24px;font-weight:600;color:var(--paper);">Class Room · Daily Diary</h1>
              <p style="font-size:13px;color:var(--bone-soft);">Classwork &amp; Homework posted by your teachers for <strong>${esc(state.student.class_name)}-${esc(state.student.section)}</strong>. Read-only — no student upload needed.</p>
            </div>
            <span id="d-count" class="chip chip--chartreuse tabular">${init.count} ${init.count === 1 ? 'entry' : 'entries'}</span>
          </div>
          <div class="pill-strip">
            ${subjects.map((s) => `<button type="button" class="filter-pill ${state.diarySub === s ? 'is-active' : ''}" data-dsub="${esc(s)}">${s !== 'All' ? `<span class="sub-dot" style="background:${subColor(s).bg};"></span>` : ''}${esc(s)}</button>`).join('')}
          </div>
          <div class="row-between" style="flex-wrap:wrap;gap:10px;">
            <div class="pill-strip">
              ${DIARY_TYPES.map((t) => `<button type="button" class="filter-pill ${state.diaryType === t ? 'is-active' : ''}" data-dtype="${esc(t)}">${esc(t)}</button>`).join('')}
            </div>
            <input id="d-search" class="input" style="max-width:240px;height:36px;" placeholder="Search topic or book" value="${esc(state.diaryQuery)}" aria-label="Search diary entries" />
          </div>
        </div>
        <div id="d-feed" class="stack-md">${init.html}</div>
      </div>`;

    bindAttachments(main);
    main.querySelectorAll('[data-dsub]').forEach((b) => { b.onclick = () => { state.diarySub = b.dataset.dsub; renderDiary(main); }; });
    main.querySelectorAll('[data-dtype]').forEach((b) => { b.onclick = () => { state.diaryType = b.dataset.dtype; renderDiary(main); }; });
    document.getElementById('d-search').oninput = (ev) => {
      state.diaryQuery = ev.target.value;
      const upd = buildFeed();
      const feedEl = document.getElementById('d-feed');
      const cntEl = document.getElementById('d-count');
      if (feedEl) { feedEl.innerHTML = upd.html; bindAttachments(feedEl); }
      if (cntEl) cntEl.textContent = `${upd.count} ${upd.count === 1 ? 'entry' : 'entries'}`;
    };
  }

  function renderChat(main) {
    const activeTeacher = state.teachers.find((t) => t.id === state.activeTeacherId) || null;
    main.innerHTML = `
      <div class="stack-sm">
        <div class="surface surface-moss">
          <h1 style="font-size:24px;font-weight:600;color:var(--paper);">1-to-1 Teacher Chat</h1>
          <p style="font-size:13px;color:var(--bone-soft);">Strictly private between <strong>you</strong> and each selected teacher (no other student can ever see your chat). Text only.</p>
        </div>
        <div class="chat-split">
          <div class="chat-roster">
            <div style="font-size:12px;color:var(--bone-soft);padding:4px;">Your class teachers (${state.teachers.length})</div>
            ${state.teachers.length ? state.teachers.map((t) => `
              <button type="button" class="staff-item ${activeTeacher && activeTeacher.id === t.id ? 'is-active' : ''}" data-tid="${t.id}">
                <span class="staff-avatar">${esc(initials(t.name))}</span>
                <span style="min-width:0;">
                  <div style="font-weight:600;font-size:13px;">${esc(t.name)}</div>
                  <div style="font-size:11.5px;opacity:0.8;">${t.is_ct ? 'Class Teacher · ' : ''}${esc((t.subjects || []).join(', ') || t.designation)}</div>
                </span>
              </button>`).join('') : `<div class="surface surface-sand" style="font-size:12.5px;">No teachers assigned to your class timetable yet.</div>`}
          </div>
          <div class="chat-pane">
            ${activeTeacher ? `
              <div class="chat-pane-hdr">
                <span class="staff-avatar">${esc(initials(activeTeacher.name))}</span>
                <div>
                  <div style="font-weight:600;font-size:14.5px;">${esc(activeTeacher.name)}</div>
                  <div style="font-size:12px;color:var(--soil-soft);">${activeTeacher.is_ct ? 'Class Teacher · ' : ''}${esc((activeTeacher.subjects || []).join(', ') || activeTeacher.designation)}</div>
                </div>
                <button type="button" id="st-chat-ref" class="btn btn--sm btn--outline-dark" style="margin-left:auto;">Refresh</button>
              </div>
              <div id="st-chat-stream" class="chat-stream">
                ${state.chatMessages.length ? state.chatMessages.map((m) => `
                  <div class="chat-bubble ${m.sender_role === 'student' ? 'chat-bubble--me' : 'chat-bubble--them'}">
                    <div>${esc(m.message_text)}</div>
                    <div class="chat-bubble-time">${esc(m.sender_role === 'student' ? 'You' : m.sender_name)} · ${esc((m.created_at_ist || '').slice(5, 16))} IST</div>
                  </div>`).join('') : `<div style="margin:auto;color:var(--soil-soft);font-size:13.5px;">No chat conversation yet. Say hello to ${esc(activeTeacher.name)}!</div>`}
              </div>
              <form id="st-chat-form" class="chat-composer">
                <input id="st-chat-inp" class="input" placeholder="Write a message" maxlength="1500" required aria-label="Message text" style="flex:1;background:var(--paper);color:var(--soil);" />
                ${splitCta('Send', 'terracotta', 'type="submit"')}
              </form>
            ` : `<div style="margin:auto;padding:24px;color:var(--soil-soft);">Select a teacher from the left to start chatting.</div>`}
          </div>
        </div>
      </div>`;

    main.querySelectorAll('[data-tid]').forEach((b) => {
      b.onclick = async () => {
        const isCurrent = await loadChat(b.dataset.tid);
        if (isCurrent && state.activeView === 'chat') renderChat(main);
      };
    });
    const refBtn = document.getElementById('st-chat-ref');
    if (refBtn) refBtn.onclick = async () => {
      const isCurrent = await loadChat(activeTeacher.id);
      if (isCurrent && state.activeView === 'chat') renderChat(main);
    };
    const stream = document.getElementById('st-chat-stream');
    if (stream) stream.scrollTop = stream.scrollHeight;
    const cf = document.getElementById('st-chat-form');
    if (cf) cf.onsubmit = async (e) => {
      e.preventDefault();
      const btn = cf.querySelector('button[type="submit"]');
      if (btn && btn.disabled) return;
      const inp = document.getElementById('st-chat-inp');
      const txt = inp.value.trim();
      if (!txt) return;
      const sentTid = activeTeacher.id;
      if (btn) btn.disabled = true;
      try {
        await api(`/api/student/chats/${sentTid}`, { method: 'POST', body: JSON.stringify({ message_text: txt }) });
        if (state.activeView === 'chat' && state.activeTeacherId === sentTid) {
          const isCurrent = await loadChat(sentTid);
          if (isCurrent && state.activeView === 'chat' && state.activeTeacherId === sentTid) {
            renderChat(main);
            const nextInp = document.getElementById('st-chat-inp');
            if (nextInp && typeof nextInp.focus === 'function') nextInp.focus();
          }
        }
      } catch (ex) {
        if (!ex || ex.status !== 401) toast(ex.message, 'err');
      } finally { if (btn) btn.disabled = false; }
    };
  }

  function renderMdm(main) {
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    main.innerHTML = `
      <div class="stack-md">
        <div class="surface surface-moss">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <div>
              <h1 style="font-size:24px;font-weight:600;color:var(--paper);">Mid-Day Meal (MDM) Photo Gallery</h1>
              <p style="font-size:13px;color:var(--bone-soft);">Today and this week's school meal photos (last 7 days only; older photos are deleted automatically).</p>
            </div>
            <span class="chip chip--chartreuse">7-Day Auto-Clean</span>
          </div>
        </div>
        ${state.mdmPhotos.length ? `<div class="mdm-grid" id="mdm-gal">
          ${state.mdmPhotos.map((p) => `
            <div class="mdm-card">
              <img alt="${esc(p.caption || 'Mid-Day Meal photo')}" data-mdm-fn="${esc(p.filename)}" />
              <div class="mdm-card-cap">
                <div class="row-between" style="gap:6px;">
                  <strong>${esc(p.date)}</strong>
                  <span class="chip ${p.date === todayIst ? 'chip--chartreuse' : 'chip--sand'}" style="height:20px;font-size:10px;padding:0 8px;">${p.date === todayIst ? 'Today' : 'This Week'}</span>
                </div>
                <span>${esc(p.caption || 'Mid-Day Meal')}</span>
                <span class="mono" style="font-size:11px;color:var(--soil-soft);">${esc(p.uploaded_by_name)} · ${esc(p.size_kb)} KB</span>
              </div>
            </div>`).join('')}
        </div>` : `<div class="surface surface-sand" style="text-align:center;color:var(--soil-soft);">No Mid-Day Meal photos shared in the last 7 days.</div>`}
      </div>`;
    function replaceMdmWithFallback(img) {
      if (!img || !img.parentNode) return;
      const fb = document.createElement('div');
      fb.className = 'mdm-img-fallback';
      fb.textContent = 'Photo unavailable';
      fb.style.cssText = 'width:100%;height:168px;display:flex;align-items:center;justify-content:center;background:var(--sand);color:var(--soil-soft);font-size:12.5px;';
      img.parentNode.replaceChild(fb, img);
    }
    main.querySelectorAll('[data-mdm-fn]').forEach(async (img) => {
      try {
        const u = await fetchBlobUrl(`/api/student/mdm-photos/file/${encodeURIComponent(img.dataset.mdmFn)}`);
        if (!document.contains(img)) {
          try { URL.revokeObjectURL(u); } catch (_) {}
          const idx = state.blobUrls.indexOf(u);
          if (idx >= 0) state.blobUrls.splice(idx, 1);
          return;
        }
        img.addEventListener('error', () => replaceMdmWithFallback(img), { once: true });
        img.src = u;
      } catch (ex) {
        if (ex && ex.status === 401) return;
        if (document.contains(img)) replaceMdmWithFallback(img);
      }
    });
  }

  function renderAttendance(main) {
    const a = state.attendance || { total_days: 0, present: 0, late: 0, absent: 0, attendance_pct: 0, records: [] };
    main.innerHTML = `
      <div class="stack-md">
        <div class="grid-4" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;">
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Attendance %</div><div style="font-size:28px;font-weight:600;color:var(--chartreuse);">${esc(a.attendance_pct)}%</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Present</div><div style="font-size:28px;font-weight:600;color:var(--paper);">${esc(a.present)}</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Late</div><div style="font-size:28px;font-weight:600;color:var(--terracotta);">${esc(a.late)}</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Absent</div><div style="font-size:28px;font-weight:600;color:var(--lilac);">${esc(a.absent)}</div></div>
        </div>
        <div class="surface surface-paper stack-sm">
          <h1 style="font-size:20px;font-weight:600;color:var(--soil);">My Attendance Log</h1>
          <div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Date</th><th scope="col">Status</th></tr></thead><tbody>
            ${(a.records || []).length ? a.records.map((r) => `<tr><th scope="row" class="mono">${esc(r.date)}</th><td><span class="chip ${r.status === 'P' ? 'chip--chartreuse' : r.status === 'L' ? 'chip--terracotta' : 'chip--oxblood'}">${r.status === 'P' ? 'Present' : r.status === 'L' ? 'Late' : 'Absent'}</span></td></tr>`).join('') : '<tr><td colspan="2">No attendance marked yet.</td></tr>'}
          </tbody></table></div>
        </div>
      </div>`;
  }

  function renderTimetable(main) {
    const map = {};
    state.timetable.forEach((c) => { map[`${c.day_of_week}-${c.period_no}`] = c; });
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Class Timetable · ${esc(state.student.class_name)}-${esc(state.student.section)}</h1>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th scope="col">Day</th>${[1,2,3,4,5,6,7,8].map((p) => `<th scope="col">P${p}</th>`).join('')}</tr></thead>
            <tbody>
              ${DAYS_GRID.map((d) => {
                const maxP = d === 'Sat' ? 4 : 8;
                return `<tr><th scope="row"><strong>${d}</strong></th>${[1,2,3,4,5,6,7,8].map((p) => {
                  if (p > maxP) return '<td style="opacity:0.35;">—</td>';
                  const cell = map[`${d}-${p}`];
                  const arch = cell && Number(cell.teacher_active) === 0;
                  return `<td>${cell ? `<strong>${esc(cell.subject)}</strong><br><span style="font-size:11px;opacity:0.78;">${esc(cell.short_code)}${arch ? ' (Archived)' : ''}</span>` : '—'}</td>`;
                }).join('')}</tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  const PLAY_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

  function lectureStatusLabel(st) {
    if (st === 'live') return 'Live Now';
    if (st === 'upcoming') return 'Upcoming';
    return 'Recorded';
  }

  function renderLectures(main) {
    const subjects = ['All', ...Array.from(new Set(state.lectures.map((l) => l.subject).filter(Boolean)))];
    const buildGrid = () => {
      const qLow = state.lectureQuery.toLowerCase();
      const filtered = state.lectures.filter((l) =>
        (state.lectureSub === 'All' || l.subject === state.lectureSub)
        && (state.lectureStatus === 'all' || l.status === state.lectureStatus)
        && (!qLow || `${l.title} ${l.description} ${l.subject} ${l.author_name}`.toLowerCase().includes(qLow))
      );
      if (!filtered.length) {
        return '<p style="font-size:13px;color:var(--bone-soft);">No lectures posted for your class yet.</p>';
      }
      return `<div class="lecture-grid">${filtered.map((l) => {
        const st = l.status || 'recorded';
        const dt = String(l.created_at_ist || '').slice(0, 10);
        return `
          <article class="lecture-card">
            <button type="button" class="lecture-thumb-btn" data-lwatch="${l.id}" aria-label="Watch ${esc(l.title)}">
              <img class="lecture-thumb" src="${esc(l.thumbnail_url)}" alt="${esc(l.title)}" loading="lazy" />
              <div class="lecture-thumb-fallback" style="display:none;">Video Lecture</div>
              <span class="lecture-status-pill lecture-status-pill--${esc(st)}">${esc(lectureStatusLabel(st))}</span>
              <span class="lecture-play-badge">${PLAY_SVG}</span>
            </button>
            <div class="lecture-card-body">
              <h3 class="lecture-card-title">${esc(l.title)}</h3>
              ${l.description ? `<p class="lecture-card-desc">${esc(l.description)}</p>` : ''}
              <div class="lecture-card-meta">
                ${l.subject ? `<span class="chip chip--sand">${esc(l.subject)}</span>` : ''}
                <span>${esc(l.author_name)}</span>
                ${dt ? `<span class="mono">${esc(dt)}</span>` : ''}
              </div>
              <div class="lecture-card-actions">
                <button type="button" class="btn btn--sm btn--soil" data-lwatch="${l.id}">Watch</button>
              </div>
            </div>
          </article>`;
      }).join('')}</div>`;
    };

    const active = state.activeLecture && state.lectures.find((x) => Number(x.id) === Number(state.activeLecture.id));
    main.innerHTML = `
      <div class="stack-md">
        <div id="st-lecture-player-slot">${active ? `
          <div class="lecture-player-card">
            <div class="row-between" style="flex-wrap:wrap;gap:8px;">
              <div>
                <div class="row-wrap" style="gap:8px;">
                  <span class="lecture-status-pill lecture-status-pill--${esc(active.status || 'recorded')}" style="position:static;">${esc(lectureStatusLabel(active.status || 'recorded'))}</span>
                  ${active.subject ? `<span class="chip chip--sand">${esc(active.subject)}</span>` : ''}
                </div>
                <h2 style="font-size:19px;font-weight:600;color:var(--paper);margin:8px 0 0;">${esc(active.title)}</h2>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn--sm btn--chartreuse" id="slp-doubt">Ask Doubt in Chat</button>
                <button type="button" class="btn btn--sm btn--outline" id="slp-close">Close</button>
              </div>
            </div>
            <div id="st-wbyt-mount"></div>
            ${active.description ? `<p style="font-size:13.5px;line-height:1.55;color:var(--bone-soft);margin:0;white-space:pre-line;">${esc(active.description)}</p>` : ''}
            <div style="font-size:12px;color:var(--bone-soft);border-top:1px solid var(--hairline);padding-top:8px;">Posted by <strong>${esc(active.author_name)}</strong> (${esc(active.author_post)}) · ${esc(active.class_label)} · <span class="mono">${esc(String(active.created_at_ist || '').slice(0, 16))}</span></div>
          </div>` : ''}
        </div>

        <div class="surface surface-moss stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <div>
              <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Class Lectures</h1>
              <p style="font-size:12.5px;color:var(--bone-soft);">Watch live and recorded lessons right here inside the app. Ask doubts in Teacher Chat.</p>
            </div>
            <button type="button" id="sl-refresh" class="btn btn--sm btn--chartreuse">Refresh</button>
          </div>
          <div class="row-wrap">
            <select id="sl-status" class="select" style="max-width:160px;" aria-label="Filter lectures by status">
              <option value="all" ${state.lectureStatus === 'all' ? 'selected' : ''}>All Status</option>
              <option value="live" ${state.lectureStatus === 'live' ? 'selected' : ''}>Live Now</option>
              <option value="upcoming" ${state.lectureStatus === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="recorded" ${state.lectureStatus === 'recorded' ? 'selected' : ''}>Recorded</option>
            </select>
            <input id="sl-search" class="input" style="max-width:260px;" value="${esc(state.lectureQuery)}" placeholder="Search lectures…" aria-label="Search lectures" />
          </div>
          <div class="pill-strip">
            ${subjects.map((sub) => `<button type="button" class="filter-pill ${state.lectureSub === sub ? 'is-active' : ''}" data-slsub="${esc(sub)}">${esc(sub)}</button>`).join('')}
          </div>
          <div id="sl-grid">${buildGrid()}</div>
        </div>
      </div>`;

    const bindThumbErrors = (root) => {
      (root || main).querySelectorAll('img.lecture-thumb').forEach((img) => {
        img.addEventListener('error', () => {
          img.style.display = 'none';
          if (img.nextElementSibling) img.nextElementSibling.style.display = 'flex';
        }, { once: true });
      });
    };
    const bindWatch = (root) => {
      (root || main).querySelectorAll('[data-lwatch]').forEach((el) => {
        el.onclick = () => {
          const lec = state.lectures.find((x) => Number(x.id) === Number(el.dataset.lwatch));
          if (!lec) return;
          state.activeLecture = lec;
          renderLectures(main);
          const slot = document.getElementById('st-lecture-player-slot');
          if (slot) slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      });
    };
    bindWatch(main);
    bindThumbErrors(main);
    const closeBtn = document.getElementById('slp-close');
    if (closeBtn) closeBtn.onclick = () => { if (window.WBYTPlayer) window.WBYTPlayer.destroy(); state.activeLecture = null; renderLectures(main); };
    const goDoubt = async () => {
      if (window.WBYTPlayer) window.WBYTPlayer.destroy();
      state.activeLecture = null;
      const seq = ++state.navReqSeq;
      state.activeView = 'chat';
      try {
        const res = await api('/api/student/teachers');
        if (seq !== state.navReqSeq) return;
        state.teachers = res.teachers || [];
      } catch (ex) {
        if (seq !== state.navReqSeq) return;
        if (!ex || ex.status !== 401) toast(ex.message || 'Could not load teachers.', 'err');
      }
      if (!state.activeTeacherId && state.teachers.length) state.activeTeacherId = state.teachers[0].id;
      if (state.activeTeacherId) await loadChat(state.activeTeacherId);
      if (seq === state.navReqSeq && state.token && state.student) render();
    };
    const doubtBtn = document.getElementById('slp-doubt');
    if (doubtBtn) doubtBtn.onclick = goDoubt;
    const mountEl = document.getElementById('st-wbyt-mount');
    if (active && mountEl && window.WBYTPlayer) {
      window.WBYTPlayer.mount(mountEl, { videoId: active.youtube_id, title: active.title, onDoubt: goDoubt });
    }
    const refreshGridOnly = () => {
      const grid = document.getElementById('sl-grid');
      if (grid) { grid.innerHTML = buildGrid(); bindWatch(grid); bindThumbErrors(grid); }
    };
    document.getElementById('sl-refresh').onclick = async () => {
      try {
        state.lectures = (await api('/api/student/lectures')).lectures || [];
        const stillExists = state.activeLecture && state.lectures.find((x) => Number(x.id) === Number(state.activeLecture.id));
        if (stillExists) {
          refreshGridOnly();
        } else {
          state.activeLecture = null;
          renderLectures(main);
        }
      } catch (ex) {
        if (!ex || ex.status !== 401) toast(ex.message, 'err');
      }
    };
    document.getElementById('sl-status').onchange = (e) => {
      state.lectureStatus = e.target.value;
      refreshGridOnly();
    };
    document.getElementById('sl-search').oninput = (e) => {
      state.lectureQuery = e.target.value;
      refreshGridOnly();
    };
    main.querySelectorAll('[data-slsub]').forEach((b) => {
      b.onclick = () => {
        state.lectureSub = b.dataset.slsub;
        main.querySelectorAll('[data-slsub]').forEach((pill) => {
          pill.classList.toggle('is-active', pill.dataset.slsub === state.lectureSub);
        });
        refreshGridOnly();
      };
    });
  }

  function renderNotices(main) {
    main.innerHTML = `
      <div class="stack-md">
        <div class="surface surface-moss stack-sm">
          <h1 style="font-size:22px;font-weight:600;color:var(--paper);">School Notices &amp; Circulars</h1>
          <p style="font-size:12.5px;color:var(--bone-soft);">Click any notice or <strong>View</strong> to read it right here — download is optional.</p>
          <div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Notice</th><th scope="col">Size</th><th scope="col">Date</th><th scope="col">Action</th></tr></thead><tbody>
            ${state.notices.length ? state.notices.map((n) => `<tr class="pdf-row-btn" data-nview="${esc(n.filename)}" data-ntitle="${esc(n.title || n.filename)}"><th scope="row"><strong>${esc(n.title || n.filename)}</strong><div class="mono" style="font-size:10.5px;opacity:0.65;">${esc(n.filename)}</div></th><td>${esc(n.size_kb)} KB</td><td class="mono">${esc(n.modified || '')}</td><td><div class="row-wrap" style="flex-wrap:nowrap;"><button type="button" class="btn btn--sm btn--chartreuse" data-nview="${esc(n.filename)}" data-ntitle="${esc(n.title || n.filename)}">View</button><button type="button" class="btn btn--sm btn--outline" data-ndl="${esc(n.filename)}">Download</button></div></td></tr>`).join('') : '<tr><td colspan="4">No school notices published yet.</td></tr>'}
          </tbody></table></div>
        </div>
        <div id="st-notice-viewer"></div>
      </div>`;
    const slot = document.getElementById('st-notice-viewer');
    let activeBlob = null;
    let activeTabBlob = null;
    let activeTabOpened = false;
    function cleanupViewerBlobs() {
      if (activeBlob) {
        try { URL.revokeObjectURL(activeBlob); } catch (_) {}
        const idx = state.blobUrls.indexOf(activeBlob);
        if (idx >= 0) state.blobUrls.splice(idx, 1);
        activeBlob = null;
      }
      if (activeTabBlob && !activeTabOpened) {
        try { URL.revokeObjectURL(activeTabBlob); } catch (_) {}
      }
      activeTabBlob = null;
      activeTabOpened = false;
    }
    async function openNoticeInline(filename, title) {
      if (!slot || !filename) return;
      slot.innerHTML = `<div class="pdf-viewer-card"><div style="font-size:13px;color:var(--bone-soft);">Loading ${esc(title || filename)}…</div></div>`;
      if (window.WBLoader) window.WBLoader.show('Loading notice…');
      try {
        const resp = await fetchWithTimeout(`${BRIDGE_URL}/api/student/notices/download/${encodeURIComponent(filename)}`, {
          headers: { Authorization: `Bearer ${state.token}` },
          cache: 'no-store',
        }, 30000);
        if (resp.status === 401 && state.token) throw handleAuthExpired();
        if (!resp.ok) {
          const err = new Error(`Could not load notice (${resp.status}).`);
          err.status = resp.status;
          throw err;
        }
        cleanupViewerBlobs();
        const blob = new Blob([await resp.arrayBuffer()], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const tabUrl = URL.createObjectURL(blob);
        activeBlob = url;
        activeTabBlob = tabUrl;
        activeTabOpened = false;
        state.blobUrls.push(url);
        const isWebView = !!window.WBAndroid;
        slot.innerHTML = `
          <div class="pdf-viewer-card">
            <div class="row-between" style="flex-wrap:wrap;gap:8px;">
              <div>
                <div style="font-size:14px;font-weight:600;color:var(--paper);">${esc(title || filename)}</div>
                <div class="mono" style="font-size:11px;color:var(--bone-soft);">${esc(filename)}</div>
              </div>
              <div class="row-wrap">
                ${isWebView
                  ? '<button type="button" class="btn btn--sm btn--outline" id="snv-open-wv">Open in tab</button>'
                  : `<a class="btn btn--sm btn--outline" id="snv-open" href="${tabUrl}" target="_blank" rel="noopener noreferrer">Open in tab</a>`}
                <button type="button" class="btn btn--sm btn--chartreuse" id="snv-dl">Download</button>
                <button type="button" class="btn btn--sm btn--outline" id="snv-close">Close</button>
              </div>
            </div>
            <iframe class="pdf-viewer-frame" src="${url}#toolbar=1&navpanes=0" title="${esc(title || filename)}"></iframe>
          </div>`;
        const openLink = document.getElementById('snv-open');
        if (openLink) openLink.onclick = () => { activeTabOpened = true; };
        const openWv = document.getElementById('snv-open-wv');
        if (openWv) openWv.onclick = () => toast('Tap Download to open this PDF in your viewer app.');
        document.getElementById('snv-dl').onclick = async () => {
          try { await downloadBlobFile(`/api/student/notices/download/${encodeURIComponent(filename)}`, filename); }
          catch (ex) { if (!ex || ex.status !== 401) toast(ex.message, 'err'); }
        };
        document.getElementById('snv-close').onclick = () => {
          slot.innerHTML = '';
          cleanupViewerBlobs();
        };
        slot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (ex) {
        if (ex && ex.status === 401) return;
        slot.innerHTML = `<div class="notice-box">${esc(ex.message)}</div>`;
      } finally {
        if (window.WBLoader) window.WBLoader.hide();
      }
    }
    main.querySelectorAll('[data-nview]').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest('[data-ndl]')) return;
        e.stopPropagation();
        openNoticeInline(el.dataset.nview, el.dataset.ntitle);
      };
    });
    main.querySelectorAll('[data-ndl]').forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        try {
          await downloadBlobFile(`/api/student/notices/download/${encodeURIComponent(b.dataset.ndl)}`, b.dataset.ndl);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    });
  }

  function openChangePasswordModal() {
    if (activeChpwClose) activeChpwClose(false);
    const existing = document.getElementById('st-chpw-backdrop');
    if (existing) existing.remove();
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.id = 'st-chpw-backdrop';
    wrap.className = 'theme-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Change student password');
    wrap.innerHTML = `
      <div class="theme-dialog" style="max-width:440px;gap:14px;">
        <div class="row-between" style="align-items:flex-start;gap:12px;">
          <h2 style="font-size:19px;font-weight:600;color:var(--soil);margin:0;">Change Password</h2>
          <button type="button" class="btn btn--sm btn--outline-dark" id="st-chpw-close" style="flex-shrink:0;">Close</button>
        </div>
        <div id="st-chpw-err" class="notice-box" role="alert" hidden></div>
        <form id="st-chpw-form" class="stack-sm">
          <div class="field"><label for="st-cp-cur">Current password</label><input id="st-cp-cur" class="input" type="password" required autocomplete="current-password" placeholder="Enter current password" /></div>
          <div class="field"><label for="st-cp-new">New password (6–64 chars)</label><input id="st-cp-new" class="input" type="password" required minlength="6" maxlength="64" autocomplete="new-password" placeholder="Enter new password" /></div>
          <div class="field"><label for="st-cp-cfm">Confirm new password</label><input id="st-cp-cfm" class="input" type="password" required minlength="6" maxlength="64" autocomplete="new-password" placeholder="Re-enter new password" /></div>
          <div class="row-wrap" style="justify-content:flex-end;padding-top:4px;">
            <button type="button" class="btn btn--sm btn--outline-dark" id="st-chpw-cancel">Cancel</button>
            <button type="submit" class="btn btn--sm btn--soil" id="st-chpw-save">Save Password</button>
          </div>
        </form>
      </div>`;
    const dialog = wrap.querySelector('.theme-dialog');
    const close = (restoreFocus = true) => {
      document.removeEventListener('keydown', onKey);
      wrap.remove();
      activeChpwClose = null;
      if (restoreFocus && prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (_) {}
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { close(true); return; }
      if (ev.key === 'Tab' && dialog) {
        const list = Array.from(dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter((el) => el.offsetParent !== null);
        if (!list.length) { ev.preventDefault(); return; }
        const first = list[0];
        const last = list[list.length - 1];
        if (ev.shiftKey) {
          if (document.activeElement === first || !dialog.contains(document.activeElement)) { ev.preventDefault(); last.focus(); }
        } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
          ev.preventDefault(); first.focus();
        }
      }
    };
    activeChpwClose = close;
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) close(true); });
    wrap.querySelector('#st-chpw-close').onclick = () => close(true);
    wrap.querySelector('#st-chpw-cancel').onclick = () => close(true);
    wrap.querySelector('#st-chpw-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const err = wrap.querySelector('#st-chpw-err');
      err.hidden = true;
      const cur = wrap.querySelector('#st-cp-cur').value;
      const nw = wrap.querySelector('#st-cp-new').value.trim();
      const cfm = wrap.querySelector('#st-cp-cfm').value.trim();
      if (nw !== cfm) { err.textContent = 'New password and confirmation do not match.'; err.hidden = false; return; }
      if (nw.length < 6 || nw.length > 64) { err.textContent = 'New password must be 6–64 characters.'; err.hidden = false; return; }
      if (nw === cur) { err.textContent = 'New password must be different from current password.'; err.hidden = false; return; }
      const saveBtn = wrap.querySelector('#st-chpw-save');
      saveBtn.disabled = true;
      try {
        const res = await api('/api/student/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({ current_password: cur, new_password: nw }),
        });
        if (res && res.access_token) {
          state.token = res.access_token;
          writePersist('wbs_st_token', state.token);
        }
        toast('Password updated. Other active sessions signed out.', 'ok');
        close(true);
      } catch (ex) {
        if (ex && ex.status === 401) {
          close(false);
          return;
        }
        err.textContent = ex.message || 'Could not update password.';
        err.hidden = false;
      } finally {
        saveBtn.disabled = false;
      }
    };
    document.body.appendChild(wrap);
    const curInp = wrap.querySelector('#st-cp-cur');
    if (curInp && typeof curInp.focus === 'function') curInp.focus();
  }

  async function boot() {
    pollServerWake();
    if (state.token) {
      try {
        const me = await api('/api/student/auth/me', { timeoutMs: 65000 });
        state.student = me.student; state.school = me.school; state.session = me.current_session || '';
        state.bootError = '';
        await loadAllData();
      } catch (ex) {
        if (ex && ex.status === 401) {
          clearStudentSessionState();
        } else {
          // Transient 502/503/network/timeout: keep saved wbs_st_token & let user retry!
          state.student = null;
          state.bootError = (ex && ex.message) || 'School server is temporarily unreachable. Please retry.';
        }
      }
    }
    render();
  }
  boot();
})();
