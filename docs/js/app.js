/* ==========================================================================
   The Learners Group — Staff Frontend (English Only · Loam o03 + 20 Themes)
   Persistent login (localStorage, never expires until logout / new session).
   Zero offline SW cache · Zero tracking · Choices locked in USER_CHOICES_CHECKLIST.md.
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
  const ARROW_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
  const ICO_CHECK = '<span class="ico ico--sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>';
  const ICO_CLIP = '<span class="ico ico--sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></span>';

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
      if (v) return v;
    } catch (_) {}
    try {
      const leg = sessionStorage.getItem(k);
      if (leg) {
        try { localStorage.setItem(k, leg); } catch (_) {}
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

  const _initParams = new URLSearchParams(window.location.search);
  const _initHash = (window.location.hash || '').replace(/^#/, '');
  const _initialAuthMode = (
    _initParams.get('portal') === 'staff' ||
    _initParams.get('drive') ||
    _initHash.includes('setup_token=') ||
    _initHash === 'staff'
  ) ? 'login' : 'landing';

  const state = {
    token: readPersist('wbs_token'),
    schoolCode: readPersist('wbs_school_code').toUpperCase(),
    setupToken: sessionStorage.getItem('wbs_setup_token') || '',
    authMode: _initialAuthMode, // landing | login | register
    user: null,
    school: null,
    currentSession: String(new Date().getFullYear()),
    setupRequired: null,
    driveStatus: {},
    brain: {
      status: 'offline',
      stage: 'Waking Render Free server...',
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
    showArchivedStudents: false,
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
    diaryEntries: [],
    diaryFilterClass: '',
    diaryFilterType: 'All',
    lectures: [],
    lectureFilterClass: '',
    lectureFilterStatus: 'all',
    lectureQuery: '',
    activeLecturePreview: null,
    mdmPhotos: [],
    chatThreads: [],
    activeChatPair: null,
    activeChatMessages: [],
    activeChatCanReply: false,
    inspectorData: null,
    stats: { teachers: 0, photos: 0, classes: 0, students: 0, routines: 0, exams: 0, pdfs: 0 },
    chatMessages: [],
    lastLoadedAt: 0,
    pendingApprovals: [],
    toolTrace: [],
    sessionPdfs: [],
    wizardPosts: [],
    pollTimer: null,
  };

  function clearSessionState() {
    revokeStaffBlobUrls();
    state.token = '';
    state.user = null;
    state.activeView = 'overview';
    state.opsTab = 'routine';
    state.posts = [];
    state.teachers = [];
    state.users = [];
    state.classes = [];
    state.students = [];
    state.showArchivedStudents = false;
    state.selectedClassFilter = '';
    state.selectedRemarksStudent = null;
    state.remarksList = [];
    state.routineClassId = null;
    state.routineCells = [];
    state.pdfs = [];
    state.sessionsMeta = [];
    state.pendingPromotionCount = 0;
    state.archiveLabel = '';
    state.archiveResource = 'students';
    state.archiveRows = [];
    state.auditLogs = [];
    state.auditFilter = '';
    state.diaryEntries = [];
    state.diaryFilterClass = '';
    state.diaryFilterType = 'All';
    state.lectures = [];
    state.lectureFilterClass = '';
    state.lectureFilterStatus = 'all';
    state.lectureQuery = '';
    state.activeLecturePreview = null;
    if (window.WBYTPlayer) window.WBYTPlayer.destroy();
    state.mdmPhotos = [];
    state.chatThreads = [];
    state.activeChatPair = null;
    state.activeChatMessages = [];
    state.activeChatCanReply = false;
    state.inspectorData = null;
    state.stats = { teachers: 0, photos: 0, classes: 0, students: 0, routines: 0, exams: 0, pdfs: 0 };
    state.chatMessages = [];
    state.pendingApprovals = [];
    state.toolTrace = [];
    state.sessionPdfs = [];
    removePersist('wbs_token');
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function humanLabel(key) {
    return String(key || '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (m) => m.toUpperCase())
      .replace(/\bPct\b/g, '%')
      .replace(/\bId\b/g, 'ID')
      .replace(/\bUid\b/g, 'ID')
      .replace(/\bMdm\b/g, 'MDM')
      .replace(/\bPdf\b/g, 'PDF')
      .replace(/\bInr\b/g, 'INR')
      .replace(/\bKg\b/g, 'kg');
  }

  function formatCellValue(val) {
    if (val === null || val === undefined || val === '') return '—';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    if (Array.isArray(val)) return val.length ? val.map((x) => formatCellValue(x)).join(', ') : '—';
    if (typeof val === 'object') return Object.entries(val).map(([k, v]) => `${humanLabel(k)}: ${formatCellValue(v)}`).join(' · ');
    return String(val);
  }

  function renderRowsTable(rows, emptyMsg = 'No records found') {
    if (!Array.isArray(rows) || !rows.length) {
      return `<p style="font-size:13px;color:var(--soil-soft);">${esc(emptyMsg)}</p>`;
    }
    const cols = Array.from(new Set(rows.slice(0, 60).flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : ['value']))));
    const note = rows.length > 60 ? `<p style="font-size:12px;color:var(--soil-soft);margin-top:8px;">Showing first 60 of ${rows.length} records.</p>` : '';
    return `<div class="table-wrap"><table class="data-table"><thead><tr>${cols.map((c) => `<th>${esc(humanLabel(c))}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 60).map((r) => `<tr>${cols.map((c) => `<td>${esc(formatCellValue(r && typeof r === 'object' ? r[c] : r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${note}`;
  }

  function renderReadableResult(data) {
    if (!data || typeof data !== 'object') {
      return `<div style="font-size:13px;color:var(--soil);">${esc(formatCellValue(data))}</div>`;
    }
    const scalars = [];
    const arrays = [];
    const dicts = [];
    Object.entries(data).forEach(([k, v]) => {
      if (v === null || v === undefined || v === '') return;
      if (Array.isArray(v)) {
        if (v.length && typeof v[0] === 'object') arrays.push([k, v]);
        else if (v.length) scalars.push([k, v.join(', ')]);
      } else if (typeof v === 'object') {
        dicts.push([k, v]);
      } else {
        scalars.push([k, formatCellValue(v)]);
      }
    });
    const parts = [];
    if (scalars.length) {
      parts.push(`<div class="kv-grid">${scalars.map(([k, v]) => `<div class="kv-row"><span class="kv-key">${esc(humanLabel(k))}</span><span class="kv-val">${esc(v)}</span></div>`).join('')}</div>`);
    }
    dicts.forEach(([k, obj]) => {
      const entries = Object.entries(obj).map(([dk, dv]) => `<div class="kv-row"><span class="kv-key">${esc(humanLabel(dk))}</span><span class="kv-val">${esc(formatCellValue(dv))}</span></div>`).join('');
      if (entries) parts.push(`<div class="stack-xs"><strong style="font-size:12.5px;color:var(--soil);">${esc(humanLabel(k))}</strong><div class="kv-grid">${entries}</div></div>`);
    });
    arrays.forEach(([k, arr]) => {
      parts.push(`<div class="stack-xs"><strong style="font-size:12.5px;color:var(--soil);">${esc(humanLabel(k))} (${arr.length})</strong>${renderRowsTable(arr)}</div>`);
    });
    return `<div class="stack-sm">${parts.join('') || '<div style="font-size:13px;color:var(--soil-soft);">Completed</div>'}</div>`;
  }

  function renderChatMarkdown(text) {
    // XSS-safe: escape HTML FIRST, then convert **bold** to <strong> and strip raw `backticks`.
    const safe = esc(text == null ? '' : String(text));
    return safe
      .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+?)`/g, '$1');
  }

  function summarizeToolResult(tool, res) {
    if (!res || typeof res !== 'object') return `Applied ${humanLabel(tool)}.`;
    if (res.error) {
      let msg = `Could not complete **${humanLabel(tool)}**: ${res.error}`;
      if (Array.isArray(res.diagnostics) && res.diagnostics.length) {
        msg += '\n' + res.diagnostics.map((d) => `- ${d}`).join('\n');
      }
      return msg;
    }
    if (res.filename) return `Generated ${res.filename} and saved it to PDF Archive.`;
    if (res.substitution_slip_pdf) return `Marked absent and saved ${res.substitution_slip_pdf}.`;
    const bits = [];
    if (res.class) bits.push(res.class);
    if (res.date) bits.push(res.date);
    if (typeof res.marks_saved === 'number') bits.push(`${res.marks_saved} marks saved`);
    if (typeof res.total_students === 'number') bits.push(`${res.total_students} students`);
    if (typeof res.total_duties_assigned === 'number') bits.push(`${res.total_duties_assigned} duties assigned`);
    if (typeof res.total_periods_scheduled === 'number') bits.push(`${res.total_periods_scheduled} periods scheduled`);
    if (typeof res.saved_count === 'number') bits.push(`${res.saved_count} saved`);
    if (res.new_status) bits.push(`status ${res.new_status}`);
    if (typeof res.total_rice_kg_used === 'number') bits.push(`${res.total_rice_kg_used} kg rice`);
    let outMsg = `Applied **${humanLabel(tool)}**${bits.length ? ' — ' + bits.join(', ') : ''}.`;
    if (Array.isArray(res.warnings) && res.warnings.length) {
      outMsg += '\n' + res.warnings.map((w) => `- ${w}`).join('\n');
    }
    return outMsg;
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
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { document.removeEventListener('keydown', onKey); bd.remove(); };
    bd.onclick = (e) => { if (e.target === bd) close(); };
    bd.querySelector('#wbs-modal-cancel').onclick = close;
    document.addEventListener('keydown', onKey);
    const first = bd.querySelector('input, select');
    if (first) first.focus();
    const secBtn = bd.querySelector('#wbs-modal-sec');
    if (secBtn && onSecondary) {
      secBtn.onclick = () => withBusy(secBtn, async () => {
        try { await onSecondary(); close(); }
        catch (ex) { const err = bd.querySelector('#wbs-modal-err'); err.textContent = ex.message; err.hidden = false; }
      });
    }
    bd.querySelector('#wbs-modal-form').onsubmit = (e) => {
      e.preventDefault();
      const vals = {};
      fields.forEach((f, i) => { vals[f.name] = bd.querySelector(`#wbs-mf-${i}`).value; });
      const okBtn = bd.querySelector('#wbs-modal-ok');
      withBusy(okBtn, async () => {
        try { await onSubmit(vals); close(); }
        catch (ex) { const err = bd.querySelector('#wbs-modal-err'); err.textContent = ex.message; err.hidden = false; }
      });
    };
  }

  function openConfirmModal(title, description, confirmLabel, onConfirm) {
    return openModal({ title, description, fields: [], submitLabel: confirmLabel || 'Confirm', onSubmit: onConfirm });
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
  function isInspector() { return !!(state.user && state.user.is_inspector); }
  function isCTOf(classId) { return !!(state.user && (state.user.ct_class_ids || []).includes(Number(classId))); }
  function canUploadMdmPhoto() { return isHead() || /mdm|mid-day/i.test((state.user && state.user.post_name) || ''); }

  async function compressImageToWebp(file, maxEdge = 1280) {
    // Auto-compresses MDM photos to the smallest crisp WebP (target ~60-120 KB) before upload!
    const bmp = await createImageBitmap(file);
    let w = bmp.width, h = bmp.height;
    if (w > maxEdge || h > maxEdge) {
      const ratio = Math.min(maxEdge / w, maxEdge / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    for (const q of [0.76, 0.62, 0.48, 0.36]) {
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/webp', q));
      if (blob && (blob.size <= 140 * 1024 || q === 0.36)) {
        const mime = blob.type || 'image/webp';
        const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
        return new File([blob], `mdm_meal${ext}`, { type: mime });
      }
    }
    const fallback = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.65));
    return new File([fallback], 'mdm_meal.jpg', { type: (fallback && fallback.type) || 'image/jpeg' });
  }

  const _activeBlobUrls = [];
  function revokeStaffBlobUrls() {
    while (_activeBlobUrls.length) {
      try { URL.revokeObjectURL(_activeBlobUrls.pop()); } catch (_) {}
    }
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 45000) {
    if (typeof AbortController === 'undefined') return fetch(url, options);
    const ac = new AbortController();
    const timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, timeoutMs);
    const opts = Object.assign({}, options, { signal: ac.signal });
    try {
      return await fetch(url, opts);
    } finally {
      clearTimeout(timer);
    }
  }

  function handleAuthExpired(msg) {
    if (!state.token) return;
    clearSessionState();
    toast(msg || 'Session ended. Please sign in again.', 'err');
    render();
  }

  async function fetchAuthBlobUrl(path) {
    if (window.WBLoader) window.WBLoader.show('Loading file…');
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' }, 45000);
    } finally {
      if (window.WBLoader) window.WBLoader.hide();
    }
    if (resp.status === 401) { handleAuthExpired('Session ended. Please sign in again.'); throw new Error('Session expired.'); }
    if (!resp.ok) throw new Error('File unavailable.');
    const u = URL.createObjectURL(await resp.blob());
    _activeBlobUrls.push(u);
    return u;
  }

  async function downloadAuthBlob(path, filename) {
    if (window.WBLoader) window.WBLoader.show('Downloading…');
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, { headers: { Authorization: `Bearer ${state.token}` }, cache: 'no-store' }, 60000);
    } finally {
      if (window.WBLoader) window.WBLoader.hide();
    }
    if (resp.status === 401) { handleAuthExpired('Session ended. Please sign in again.'); throw new Error('Session expired.'); }
    if (!resp.ok) throw new Error('File unavailable.');
    const u = URL.createObjectURL(await resp.blob());
    const a = document.createElement('a');
    a.href = u;
    a.download = filename || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(u); } catch (_) {} }, 30000);
  }

  async function api(path, options = {}) {
    // Do NOT send custom Cache-Control request header (breaks CORS preflight); fetch cache:'no-store' handles it cleanly!
    const headers = Object.assign({}, options.headers || {});
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const isQuiet = path.startsWith('/api/bridge/status') || path.startsWith('/api/health') || path === '/api/ai/chat' || !!options.quietLoader;
    const isHeavy = /\/(bulk-import|sessions\/complete|ai\/chat|tools\/call|setup\/complete)/.test(path);
    const timeoutMs = options.timeoutMs || (isHeavy ? 90000 : 45000);
    if (!isQuiet && window.WBLoader) window.WBLoader.show('Loading…');
    const fetchOpts = Object.assign({ cache: 'no-store' }, options, { headers });
    delete fetchOpts.quietLoader;
    delete fetchOpts.timeoutMs;
    let resp;
    try {
      resp = await fetchWithTimeout(`${BRIDGE_URL}${path}`, fetchOpts, timeoutMs);
    } catch (netErr) {
      if (netErr && netErr.name === 'AbortError') {
        const te = new Error('Request timed out. The server may still be waking up — please retry.');
        te.isTimeout = true;
        throw te;
      }
      throw netErr;
    } finally {
      if (!isQuiet && window.WBLoader) window.WBLoader.hide();
    }
    const ct = resp.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await resp.json() : await resp.text();
    if (!resp.ok) {
      const msg = (data && (data.detail || data.error)) || `Request failed (${resp.status})`;
      if (resp.status === 401 && path !== '/api/auth/login' && path !== '/api/setup/complete' && state.token) {
        handleAuthExpired(msg);
      }
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function downloadPdf(filename) {
    if (window.WBLoader) window.WBLoader.show('Downloading PDF…');
    try {
      const resp = await fetchWithTimeout(`${BRIDGE_URL}/api/pdfs/download/${encodeURIComponent(filename)}`, {
        cache: 'no-store',
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      }, 60000);
      if (resp.status === 401) { handleAuthExpired('Session ended. Please sign in again.'); return; }
      if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`Downloaded ${filename}`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
    finally { if (window.WBLoader) window.WBLoader.hide(); }
  }

  // ==========================================================================
  // LIVE MULTI-SCHOOL SERVER STATUS (AUTO-AWAKE ON RENDER FREE + TURSO)
  // ==========================================================================
  function normalizeSchoolCode(raw) {
    return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 24);
  }

  function consumeDriveCallbackParams() {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    const hashSetupTok = hashParams.get('setup_token') || '';
    if (hashSetupTok) {
      state.setupToken = hashSetupTok;
      try { sessionStorage.setItem('wbs_setup_token', hashSetupTok); } catch (_) {}
      hashParams.delete('setup_token');
    }
    const schoolParam = normalizeSchoolCode(params.get('school') || '');
    if (schoolParam) {
      state.schoolCode = schoolParam;
      writePersist('wbs_school_code', schoolParam);
    }
    const drv = params.get('drive');
    if (drv || hashSetupTok) {
      const email = params.get('email') || '';
      const msg = params.get('msg') || '';
      if (drv === 'linked') {
        state.authMode = 'register';
        toast(`Google Drive linked for ${schoolParam}${email ? ` (${email})` : ''}. Finish Step 2 below.`, 'ok');
      } else if (drv === 'existing') {
        state.authMode = 'login';
        state.setupToken = '';
        try { sessionStorage.removeItem('wbs_setup_token'); } catch (_) {}
        toast(`Existing school ${schoolParam} found — ready to sign in.`, 'ok');
      } else if (drv === 'relinked') {
        toast(`Google Drive relinked${email ? ` (${email})` : ''}.`, 'ok');
      } else if (drv === 'error') {
        const friendly = msg === 'code_reserved'
          ? 'This School Code is temporarily reserved (15 min) for another signup. Pick a different code or retry later.'
          : msg === 'already_registered'
            ? 'This School Code is already registered.'
            : `Could not link Google Drive (${msg || 'cancelled'}). Please try again.`;
        toast(friendly, 'err');
      }
      params.delete('drive');
      params.delete('email');
      params.delete('persisted');
      params.delete('msg');
      const newHash = hashParams.toString() ? `#${hashParams.toString()}` : '';
      const clean = window.location.pathname + (params.toString() ? `?${params.toString()}` : '') + newHash;
      window.history.replaceState({}, document.title, clean);
    }
  }

  function buildRegisterDriveOAuthUrl(schoolCode) {
    const qs = new URLSearchParams({
      school_code: normalizeSchoolCode(schoolCode),
      origin: window.location.origin,
      return_path: window.location.pathname,
    });
    return `${BRIDGE_URL}/api/drive/oauth/start?${qs.toString()}`;
  }

  async function startAdminDriveRelink() {
    try {
      // Single-use 60s ticket via Bearer header — Admin's 12h JWT NEVER touches a URL!
      const res = await api('/api/drive/oauth/ticket', { method: 'POST' });
      const qs = new URLSearchParams({
        ticket: res.ticket,
        origin: window.location.origin,
        return_path: window.location.pathname,
      });
      window.location.href = `${BRIDGE_URL}/api/drive/oauth/start?${qs.toString()}`;
    } catch (ex) {
      toast(ex.message || 'Could not start Drive relink.', 'err');
    }
  }

  function wakeBarHtml() {
    const b = state.brain;
    const cls = b.status === 'ready' ? 'is-ready' : b.status === 'waking' ? 'is-waking' : '';
    const dotCls = b.status === 'ready' ? 'dot--ready' : b.status === 'waking' ? 'dot--waking' : 'dot--offline';
    const label = b.status === 'ready'
      ? (b.drive_connected ? 'School server ready' : 'Server awake · Setup needed')
      : 'Waking school server…';
    const scale = Math.max(0, Math.min(1, (Number(b.progress_pct) || 0) / 100)).toFixed(3);
    return `
      <div class="wake-bar-card ${cls}">
        <div class="wake-bar-row">
          <div class="row-wrap">
            <span class="dot ${dotCls}"></span>
            <strong style="font-size:13px;">${esc(label)}</strong>
            ${b.drive_connected ? `<span class="chip chip--chartreuse">Connected</span>` : (b.colab_reachable ? `<span class="chip chip--terracotta">Setup needed</span>` : '')}
          </div>
          <span class="mono" style="font-size:12px;color:var(--bone-soft);">${esc(b.model_name || 'AI ready')}</span>
        </div>
        <div class="wake-track" role="progressbar" aria-label="Server status" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${b.progress_pct}"><div class="wake-fill" style="transform:scaleX(${scale})"></div></div>
        <div style="font-size:12.5px;color:var(--bone-soft);">${esc(state.user ? 'Connected to your school Google Drive workspace.' : (state.authMode === 'register' && b.colab_reachable ? 'Server ready — complete Step 1 and Step 2 below to register your school.' : (b.stage || '')))}</div>
      </div>`;
  }

  async function pollBridgeStatus() {
    if (state.user && state.token && state.brain.colab_reachable) { clearTimeout(state.pollTimer); return; }
    if (document.hidden) {
      clearTimeout(state.pollTimer);
      state.pollTimer = setTimeout(pollBridgeStatus, POLL_IDLE_MS);
      return;
    }
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), 12000) : null;
    try {
      const resp = await fetch(`${BRIDGE_URL}/api/bridge/status`, { cache: 'no-store', signal: ac ? ac.signal : undefined });
      if (resp.ok) {
        const prev = state.brain.colab_reachable;
        state.brain = await resp.json();
        if (state.brain.colab_reachable && (!prev || state.setupRequired === null)) {
          await checkSetupAndSession();
        } else {
          refreshStatusOnly();
        }
      } else {
        // Render 502/503 while container wakes from sleep (Bug #11 fix!)
        state.brain = Object.assign({}, state.brain, {
          status: 'waking', progress_pct: 45, eta_seconds: null, colab_reachable: false, drive_connected: false,
          stage: `Starting school server (HTTP ${resp.status}, usually ~50s after idle)...`,
        });
        refreshStatusOnly();
      }
    } catch (_) {
      state.brain = Object.assign({}, state.brain, {
        status: 'waking', progress_pct: 35, eta_seconds: null, colab_reachable: false, drive_connected: false,
        stage: 'Starting school server (first open after idle takes ~50s)...',
      });
      refreshStatusOnly();
    } finally {
      if (timer) clearTimeout(timer);
    }
    clearTimeout(state.pollTimer);
    if (!(state.user && state.token && state.brain.colab_reachable)) {
      state.pollTimer = setTimeout(pollBridgeStatus, (!state.brain.colab_reachable || state.brain.status === 'waking') ? POLL_WAKING_MS : POLL_IDLE_MS);
    }
  }

  function refreshStatusOnly() {
    const a = document.getElementById('auth-wake-slot'); if (a) a.innerHTML = wakeBarHtml();
    const b = document.getElementById('app-wake-slot'); if (b) b.innerHTML = wakeBarHtml();
    const p = document.getElementById('topbar-brain-pill');
    if (p) {
      const st = state.brain.status;
      p.className = `chip ${st === 'ready' ? 'chip--chartreuse' : st === 'waking' ? 'chip--terracotta' : 'chip--oxblood'}`;
      p.textContent = st === 'ready' ? (state.brain.drive_connected ? 'Drive Ready' : 'Server Ready') : 'Waking…';
    }
    const lb = document.getElementById('login-submit-btn');
    if (lb) {
      lb.disabled = !state.brain.colab_reachable;
      const lbl = lb.querySelector('.split-cta__label');
      if (lbl) lbl.textContent = state.brain.colab_reachable ? 'Sign In' : 'Waking Server…';
    }
  }

  async function checkSetupAndSession() {
    if (!state.brain.colab_reachable) { render(); return; }
    try {
      if (state.token) {
        try {
          const me = await api('/api/auth/me');
          state.user = me.user;
          if (me.school_code) {
            state.schoolCode = me.school_code;
            writePersist('wbs_school_code', state.schoolCode);
          }
          state.currentSession = me.current_session || state.currentSession;
          state.setupRequired = false;
          await loadWorkspaceData();
          render();
          return;
        } catch (ex) {
          // Only wipe persistent login on HTTP 401 (already cleared by api()); preserve token across cold-start / 5xx blips!
          if (ex && ex.status === 401) {
            clearSessionState();
          } else {
            toast('Server temporarily unreachable — your session is saved. Please refresh in a moment.', 'err');
            render();
            return;
          }
        }
      }
      if (state.schoolCode) {
        const st = await api(`/api/setup/status?school_code=${encodeURIComponent(state.schoolCode)}`);
        state.driveStatus = st.drive || state.brain.drive || {};
        state.setupRequired = !!st.setup_required;
        state.school = st.school || null;
        state.currentSession = st.current_session || state.currentSession;
        if (state.authMode === 'register' && !st.setup_required) {
          state.authMode = 'login';
        } else if (state.setupToken && st.setup_required && st.drive && st.drive.connected) {
          state.authMode = 'register';
        }
      } else {
        state.setupRequired = false;
        state.driveStatus = state.brain.drive || {};
      }
    } catch (_) { state.setupRequired = false; }
    render();
  }

  async function loadWorkspaceData(force = true, quietLoader = false) {
    if (!state.token || !state.brain.colab_reachable) return;
    if (!force && state.lastLoadedAt && (Date.now() - state.lastLoadedAt) < 30000) return;
    const qOpt = quietLoader ? { quietLoader: true } : undefined;
    try {
      if (isInspector()) {
        const [insp, sessRes] = await Promise.all([api('/api/inspector/overview', qOpt), api('/api/sessions', qOpt)]);
        state.inspectorData = insp;
        state.diaryEntries = insp.diary || [];
        state.mdmPhotos = insp.mdm_photos || [];
        state.pdfs = insp.notices || [];
        state.sessionsMeta = sessRes.sessions || [];
        state.school = insp.school || state.school;
        state.currentSession = insp.current_session || state.currentSession;
        if (!['inspector', 'diary', 'mdmphotos', 'pdfs', 'sessions'].includes(state.activeView)) {
          state.activeView = 'inspector';
        }
        state.lastLoadedAt = Date.now();
        return;
      }
      const [ov, pRes, tRes, cRes, sRes, pdfRes, dRes, lecRes, mRes] = await Promise.all([
        api('/api/dashboard/overview', qOpt),
        api('/api/posts', qOpt),
        api('/api/teachers', qOpt),
        api('/api/classes', qOpt),
        api((isHead() && state.showArchivedStudents) ? '/api/students?include_archived=1' : '/api/students', qOpt),
        api('/api/pdfs', qOpt),
        api('/api/diary', qOpt),
        api('/api/lectures', qOpt),
        api('/api/mdm/photos', qOpt),
      ]);
      state.stats = ov.stats || state.stats;
      state.school = ov.school || state.school;
      state.currentSession = ov.current_session || state.currentSession;
      state.posts = pRes.posts || [];
      state.teachers = tRes.teachers || [];
      state.classes = cRes.classes || [];
      state.students = sRes.students || [];
      state.pdfs = pdfRes.pdfs || [];
      state.diaryEntries = dRes.entries || [];
      state.lectures = lecRes.lectures || [];
      state.mdmPhotos = mRes.photos || [];
      if (!state.routineClassId && state.classes.length) state.routineClassId = state.classes[0].id;
      if (isHead()) {
        const [aRes, sessRes, chRes] = await Promise.all([api('/api/audit-logs?limit=200', qOpt), api('/api/sessions', qOpt), api('/api/teacher/chats/threads', qOpt)]);
        state.auditLogs = aRes.logs || [];
        state.sessionsMeta = sessRes.sessions || [];
        state.pendingPromotionCount = Number(sessRes.pending_promotion_count || 0);
        state.chatThreads = chRes.threads || [];
      } else {
        try {
          const chRes = await api('/api/teacher/chats/threads', qOpt);
          state.chatThreads = chRes.threads || [];
        } catch (_) { state.chatThreads = []; }
      }
      if (isSuperAdmin()) {
        const uRes = await api('/api/users', qOpt);
        state.users = uRes.users || [];
      }
      state.lastLoadedAt = Date.now();
    } catch (e) {
      if (e.status === 401) {
        clearSessionState();
        toast(e.message || 'Session ended.', 'err');
        render();
      }
    }
  }

  // ==========================================================================
  // ROOT RENDER
  // ==========================================================================
  function stopLandingHelix() {
    if (state._landingHelix) {
      try {
        if (typeof state._landingHelix.destroy === 'function') state._landingHelix.destroy();
        else state._landingHelix.stop();
      } catch (_) {}
      state._landingHelix = null;
    }
    if (state._landingThemeHandler) {
      window.removeEventListener('wbthemechange', state._landingThemeHandler);
      state._landingThemeHandler = null;
    }
  }

  function render() {
    const authEl = document.getElementById('auth-screen');
    const shellEl = document.getElementById('app-shell');
    const showLanding = !(state.user && state.token) && !(state.brain.colab_reachable && state.authMode === 'register') && state.authMode === 'landing';
    if (!showLanding) stopLandingHelix();
    if (state.user && state.token) {
      authEl.hidden = true; shellEl.hidden = false;
      renderSidebar(); renderTopbar(); renderMain(); renderFooter();
    } else {
      shellEl.hidden = true; authEl.hidden = false;
      if (state.brain.colab_reachable && state.authMode === 'register') renderSetupWizard(authEl);
      else if (state.authMode === 'landing') renderLanding(authEl);
      else renderLogin(authEl);
    }
    if (window.WBThemes) window.WBThemes.syncTriggerButtons();
    if (window.WBPWA) window.WBPWA.syncInstallButtons();
  }

  // ==========================================================================
  // LANDING SCREEN (Unslop welcome page + live looping Helix 3D mark)
  // ==========================================================================
  const ICO_ROLE_STAFF = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="3" y1="12" x2="21" y2="12"/></svg>';
  const ICO_ROLE_STUDENT = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/></svg>';
  const ICO_HL_DIARY = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
  const ICO_HL_CAL = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
  const ICO_HL_NOTICE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>';

  function renderLanding(el) {
    stopLandingHelix();
    el.innerHTML = `
      <div class="landing-wrap">
        <header class="landing-top">
          <div class="brand-lockup">
            <img class="brand-mark" src="./icons/logo-mark.png" alt="The Learners Group logo" />
            <div class="brand-wordmark">the learners group</div>
          </div>
          <div class="landing-top-actions">
            <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
            <button type="button" class="btn--install-sq" data-install-trigger data-install-square hidden>Add to Home</button>
          </div>
        </header>

        <section class="landing-hero" aria-labelledby="landing-title">
          <div class="landing-copy">
            <h1 id="landing-title" class="landing-title">Welcome to The Learners Group</h1>
            <p class="landing-sub">Daily attendance, class diaries, timetables, examinations, and school notices organized in one calm workspace for staff and students.</p>
            <div class="landing-action-block">
              <p class="landing-prompt">Login as</p>
              <div class="landing-roles">
                <button type="button" id="landing-staff-btn" class="landing-role-btn landing-role-btn--staff">
                  ${ICO_ROLE_STAFF}
                  <span>Teacher / Admin</span>
                </button>
                <a class="landing-role-btn landing-role-btn--student" href="./student/">
                  ${ICO_ROLE_STUDENT}
                  <span>Student</span>
                </a>
              </div>
            </div>
          </div>

          <div class="landing-stage-card" aria-hidden="true">
            <div id="landing-helix-host" class="landing-helix-host"></div>
          </div>
        </section>

        <section class="landing-highlights" aria-label="Workspace highlights">
          <div class="landing-hl">
            <span class="landing-hl-ico">${ICO_HL_DIARY}</span>
            <div>
              <h2 class="landing-hl-title">Attendance &amp; Diaries</h2>
              <p class="landing-hl-desc">Track daily roll call, classwork, homework, and shared lesson notes.</p>
            </div>
          </div>
          <div class="landing-hl">
            <span class="landing-hl-ico">${ICO_HL_CAL}</span>
            <div>
              <h2 class="landing-hl-title">Timetables &amp; Exams</h2>
              <p class="landing-hl-desc">Manage weekly routines, exam schedules, invigilation, and report cards.</p>
            </div>
          </div>
          <div class="landing-hl">
            <span class="landing-hl-ico">${ICO_HL_NOTICE}</span>
            <div>
              <h2 class="landing-hl-title">Notices &amp; Meal Records</h2>
              <p class="landing-hl-desc">Read official school circulars, teacher messages, and daily meal logs.</p>
            </div>
          </div>
        </section>
      </div>`;

    const helixHost = document.getElementById('landing-helix-host');
    if (helixHost && window.WBLoader && typeof window.WBLoader.mount === 'function') {
      const hv = window.WBLoader.mount(helixHost);
      state._landingHelix = hv;
      state._landingThemeHandler = () => {
        if (state._landingHelix && typeof state._landingHelix.refresh === 'function') {
          state._landingHelix.refresh();
        }
      };
      window.addEventListener('wbthemechange', state._landingThemeHandler);
    }

    document.getElementById('landing-staff-btn').onclick = () => {
      stopLandingHelix();
      state.authMode = 'login';
      render();
    };
  }

  // ==========================================================================
  // LOGIN SCREEN (School Code + Username + Password)
  // ==========================================================================
  function renderLogin(el) {
    el.innerHTML = `
      <div class="auth-box stack-md">
        <div class="auth-top-bar">
          <div class="brand-lockup"><img class="brand-mark" src="./icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
          <div class="auth-top-actions">
            <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
            <span class="chip chip--lilac">Private workspace</span>
            <button type="button" class="btn--install-sq" data-install-trigger data-install-square hidden>Add to Home</button>
          </div>
        </div>
        <div id="auth-wake-slot" role="status" aria-live="polite">${wakeBarHtml()}</div>
        <div class="surface surface-moss stack-md">
          <div>
            <h1 style="font-size:24px;font-weight:500;color:var(--paper);">Sign in to school workspace</h1>
            <p style="font-size:13px;color:var(--bone-soft);margin-top:4px;">Enter your School Code, username, and password. One active device per account.</p>
          </div>
          <div id="login-err" class="notice-box" role="alert" hidden></div>
          <form id="login-form" class="stack-sm">
            <div class="field"><label>School Code</label><input id="l-scode" class="input mono" required autocomplete="off" value="${esc(state.schoolCode)}" placeholder="BHS-01" /></div>
            <div class="field"><label>Username</label><input id="l-user" class="input" required autocomplete="username" placeholder="Enter your username" /></div>
            <div class="field"><label>Password</label><input id="l-pass" class="input" type="password" required autocomplete="current-password" placeholder="Enter password" /></div>
            <div class="row-between" style="flex-wrap:wrap;gap:10px;padding-top:4px;">
              ${splitCta(state.brain.colab_reachable ? 'Sign In' : 'Waking Server…', 'chartreuse', `id="login-submit-btn" type="submit" style="align-self:flex-start;" ${state.brain.colab_reachable ? '' : 'disabled'}`)}
              <div class="row-wrap">
                <button type="button" id="login-back-btn" class="btn btn--sm btn--outline">← Back</button>
                <button type="button" id="go-register-btn" class="btn btn--sm btn--outline">+ Register a new school</button>
                <a class="btn btn--sm btn--outline" href="./privacy.html">Privacy policy</a>
              </div>
            </div>
          </form>
          ${!state.brain.colab_reachable ? `
            <div style="border-top:1px solid var(--hairline);padding-top:12px;" class="stack-xs">
              <div style="font-size:12.5px;color:var(--bone-soft);">The school server starts automatically when you open this page (usually ~50 seconds after idle). Sign-in unlocks once ready.</div>
            </div>
          ` : ''}
        </div>
      </div>`;
    document.getElementById('login-back-btn').onclick = () => {
      state.authMode = 'landing';
      render();
    };
    document.getElementById('go-register-btn').onclick = () => {
      state.authMode = 'register';
      render();
    };
    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById('login-err'); err.hidden = true;
      const btn = document.getElementById('login-submit-btn');
      const sc = normalizeSchoolCode(document.getElementById('l-scode').value);
      await withBusy(btn, async () => {
        try {
          const res = await api('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ school_code: sc, username: document.getElementById('l-user').value.trim(), password: document.getElementById('l-pass').value }),
          });
          state.schoolCode = res.school_code || sc;
          writePersist('wbs_school_code', state.schoolCode);
          state.token = res.access_token;
          writePersist('wbs_token', state.token);
          state.user = res.user;
          await loadWorkspaceData();
          state.activeView = 'overview';
          toast(`Signed in as ${state.user.full_name} (${state.user.post_name})`, 'ok');
          render();
        } catch (ex) {
          err.textContent = ex && (ex.status === 502 || ex.status === 503 || /failed to fetch/i.test(ex.message || ''))
            ? 'Server is waking up from sleep (~30–50 s on Render Free). Wait a few seconds and try Sign In again.'
            : (ex.message || 'Sign in failed.');
          err.hidden = false;
        }
      });
    };
    bindFieldLabels(el);
  }

  // ==========================================================================
  // MULTI-SCHOOL REGISTRATION & SETUP WIZARD (Step 1: School Code + Drive -> Step 2: Admin!)
  // ==========================================================================
  function renderSetupWizard(el) {
    const drv = state.driveStatus || (state.brain && state.brain.drive) || {};
    const driveLinked = !!drv.connected && !!state.schoolCode;
    const oauthReady = !!drv.oauth_app_configured;
    const regReady = drv.registry_configured !== false;
    const linkedEmail = drv.linked_email || '';
    el.innerHTML = `
      <div class="auth-box auth-box--wide stack-md">
        <div class="row-between" style="flex-wrap:wrap;gap:8px;">
          <div class="brand-lockup"><img class="brand-mark" src="./icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
          <div class="row-wrap">
            <span class="chip chip--chartreuse">Register School · Admin Only</span>
            <button type="button" class="btn--install" data-install-trigger hidden>Add to Home Screen</button>
            <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
            <a class="btn btn--sm btn--outline" href="./privacy.html">Privacy policy</a>
            <button type="button" id="back-login-btn" class="btn btn--sm btn--outline">← Back to Sign In</button>
          </div>
        </div>
        <div id="auth-wake-slot" role="status" aria-live="polite">${wakeBarHtml()}</div>
        <div class="surface surface-paper stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:10px;">
            <div style="flex:1;min-width:260px;">
              <span class="chip ${driveLinked ? 'chip--chartreuse' : 'chip--terracotta'}" style="margin-bottom:8px;">Step 1 of 2 · School Code &amp; Storage</span>
              <h2 style="font-size:18px;font-weight:600;color:var(--soil);">Pick School Code &amp; link Google Drive</h2>
              <p style="font-size:13px;color:var(--soil-soft);margin-top:4px;">Every school's records, photos, and PDFs stay inside its own Google Drive (<span class="mono">WB_School_AI/</span>).</p>
            </div>
            ${driveLinked ? `
              <div class="stack-xs" style="align-items:flex-end;">
                <span class="chip chip--chartreuse">${ICO_CHECK} ${esc(state.schoolCode)}${linkedEmail ? ' · ' + esc(linkedEmail) : ''}</span>
                ${oauthReady ? `<a class="btn btn--sm btn--outline-dark" href="${esc(buildRegisterDriveOAuthUrl(state.schoolCode))}">Switch Google account</a>` : ''}
              </div>
            ` : ''}
          </div>
          ${!regReady ? `<div class="notice-box">School registry is not configured yet. Set <span class="mono">TURSO_DATABASE_URL</span>, <span class="mono">TURSO_AUTH_TOKEN</span>, and <span class="mono">TENANT_MASTER_KEY</span> on the server.</div>` : ''}
          ${!oauthReady ? `<div class="notice-box">Set <span class="mono">GOOGLE_CLIENT_ID</span> and <span class="mono">GOOGLE_CLIENT_SECRET</span> on the server to enable Google Drive sign-in.</div>` : ''}
          ${!driveLinked && regReady && oauthReady ? `
            <div id="sc-msg" class="notice-box" hidden></div>
            <div class="row-wrap" style="align-items:flex-end;">
              <div class="field" style="flex:1;min-width:220px;"><label>Choose unique School Code *</label><input id="su-scode" class="input mono" value="${esc(state.schoolCode)}" placeholder="BHS-KOL-01" maxlength="24" /></div>
              <button type="button" id="su-check-code" class="btn btn--sm btn--outline-dark" style="height:40px;">Check availability</button>
              <button type="button" id="su-connect-drive" class="split-cta" data-variant="soil"><span class="split-cta__label">Connect Google Drive</span><span class="split-cta__circle" aria-hidden="true">${ARROW_SVG}</span></button>
            </div>
          ` : ''}
        </div>
        <form id="setup-form" class="surface surface-paper stack-md" style="${driveLinked ? '' : 'opacity:0.65;'}">
          <div>
            <span class="chip chip--sand" style="margin-bottom:8px;">Step 2 of 2 · Admin account</span>
            <h1 style="font-size:24px;font-weight:600;color:var(--soil);">Create school Admin</h1>
            <p style="font-size:13px;color:var(--soil-soft);margin-top:4px;">Only the Admin account is required now. Add HM, TIC, posts, teachers, classes, and students inside the workspace.</p>
          </div>
          <div id="su-err" class="notice-box" role="alert" hidden></div>
          <div class="grid-2">
            <div class="field"><label>School name *</label><input id="su-sname" class="input" required placeholder="Ballygunge High School (H.S.)" ${driveLinked ? '' : 'disabled'} /></div>
            <div class="field"><label>Academic session *</label><input id="su-sess" class="input mono" required value="${esc(state.currentSession || new Date().getFullYear())}" placeholder="2026-27" ${driveLinked ? '' : 'disabled'} /></div>
          </div>
          <div class="grid-2">
            <div class="field"><label>Address / District</label><input id="su-addr" class="input" placeholder="Kolkata, West Bengal" ${driveLinked ? '' : 'disabled'} /></div>
            <div class="field"><label>U-DISE Code</label><input id="su-dise" class="input mono" placeholder="19170100101" ${driveLinked ? '' : 'disabled'} /></div>
          </div>
          <div style="border-top:1px solid var(--soil-stroke);padding-top:12px;" class="grid-3">
            <div class="field"><label>Admin full name *</label><input id="su-aname" class="input" required autocomplete="name" placeholder="System Administrator" ${driveLinked ? '' : 'disabled'} /></div>
            <div class="field"><label>Admin username *</label><input id="su-auser" class="input mono" required autocomplete="off" minlength="3" placeholder="admin" ${driveLinked ? '' : 'disabled'} /></div>
            <div class="field"><label>Admin password (min 8 chars) *</label><input id="su-apass" class="input" type="password" required autocomplete="new-password" minlength="8" ${driveLinked ? '' : 'disabled'} /></div>
          </div>
          <div class="row-wrap" id="su-posts-row">
            ${DEFAULT_POSTS_PREVIEW.map((p) => `<span class="chip ${p.name === 'Admin' ? 'chip--soil' : 'chip--sand'}">${esc(p.name)}${p.badge ? ' · ' + esc(p.badge) : ''}</span>`).join('')}
            ${state.wizardPosts.map((p) => `<span class="chip chip--chartreuse">${esc(p)}</span>`).join('')}
          </div>
          <div class="row-wrap">
            <label for="su-cp" style="position:absolute;left:-9999px;">Optional custom post</label>
            <input id="su-cp" class="input" style="max-width:250px;height:36px;" placeholder="Custom post name" ${driveLinked ? '' : 'disabled'} />
            <button type="button" id="su-add-cp" class="btn btn--sm btn--outline-dark" ${driveLinked ? '' : 'disabled'}>+ Add custom post</button>
          </div>
          <div class="row-between">
            <span style="font-size:12px;color:var(--soil-soft);">${driveLinked ? 'Admin can change/remove HM, TIC, teachers &amp; passwords anytime.' : 'Connect this school Google Drive in Step 1 to unlock Step 2.'}</span>
            ${splitCta('Initialize Session & Enter', 'soil', `id="su-submit-btn" type="submit" ${driveLinked ? '' : 'disabled'}`)}
          </div>
        </form>
      </div>`;
    document.getElementById('back-login-btn').onclick = () => {
      state.authMode = 'login';
      render();
    };
    const chkBtn = document.getElementById('su-check-code');
    if (chkBtn) chkBtn.onclick = async () => {
      const inp = document.getElementById('su-scode');
      const sc = normalizeSchoolCode(inp.value);
      inp.value = sc;
      const msg = document.getElementById('sc-msg');
      msg.hidden = false;
      try {
        const res = await api(`/api/schools/check?code=${encodeURIComponent(sc)}`);
        if (!res.valid) { msg.className = 'notice-box'; msg.textContent = res.error; return; }
        if (res.exists && res.setup_completed) {
          msg.className = 'notice-box'; msg.textContent = `'${sc}' is already registered (${res.school_name || 'existing school'}). Sign in or choose another School Code.`;
        } else {
          msg.className = 'notice-box notice-box--ok'; msg.textContent = `'${sc}' is available. Click Connect Google Drive to continue.`;
        }
      } catch (ex) { msg.className = 'notice-box'; msg.textContent = ex.message; }
    };
    const connBtn = document.getElementById('su-connect-drive');
    if (connBtn) connBtn.onclick = async () => {
      const inp = document.getElementById('su-scode');
      const sc = normalizeSchoolCode(inp.value);
      inp.value = sc;
      const msg = document.getElementById('sc-msg');
      if (sc.length < 3) {
        msg.className = 'notice-box'; msg.hidden = false; msg.textContent = 'Enter a School Code (3–24 characters: A–Z, 0–9, hyphen) first.';
        return;
      }
      try {
        const res = await api(`/api/schools/check?code=${encodeURIComponent(sc)}`);
        if (!res.valid) { msg.className = 'notice-box'; msg.hidden = false; msg.textContent = res.error; return; }
        if (res.exists && res.setup_completed) {
          msg.className = 'notice-box'; msg.hidden = false; msg.textContent = `'${sc}' is already registered. Pick a unique School Code or sign in.`;
          return;
        }
        state.schoolCode = sc;
        writePersist('wbs_school_code', sc);
        window.location.href = buildRegisterDriveOAuthUrl(sc);
      } catch (ex) { msg.className = 'notice-box'; msg.hidden = false; msg.textContent = ex.message; }
    };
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
      const submitBtn = document.getElementById('su-submit-btn');
      // Double-submit lock (Bug #12 fix!)
      await withBusy(submitBtn, async () => {
        try {
          const res = await api('/api/setup/complete', {
            method: 'POST',
            body: JSON.stringify({
              school_code: state.schoolCode,
              setup_token: state.setupToken,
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
          state.setupToken = '';
          try { sessionStorage.removeItem('wbs_setup_token'); } catch (_) {}
          state.token = res.access_token;
          writePersist('wbs_token', state.token);
          state.user = res.user;
          state.currentSession = res.current_session || state.currentSession;
          state.setupRequired = false;
          state.authMode = 'login';
          await loadWorkspaceData();
          toast('School initialized in Google Drive.', 'ok');
          render();
        } catch (ex) {
          err.textContent = ex && (ex.status === 502 || ex.status === 503 || /failed to fetch/i.test(ex.message || ''))
            ? 'Server is waking up from sleep (~30–50 s on Render Free). Wait a few seconds and try Sign In again.'
            : (ex.message || 'Sign in failed.');
          err.hidden = false;
        }
      });
    };
    bindFieldLabels(el);
  }

  // ==========================================================================
  // SHELL: SIDEBAR, TOPBAR, FOOTER
  // ==========================================================================
  function renderSidebar() {
    const items = isInspector()
      ? [
          { id: 'inspector', label: 'Inspector Overview' },
          { id: 'diary', label: 'Class Diary (RO)', count: state.diaryEntries.length },
          { id: 'mdmphotos', label: 'MDM Photos (RO)', count: state.mdmPhotos.length },
          { id: 'pdfs', label: 'Notices (RO)', count: state.pdfs.length },
          { id: 'sessions', label: 'Archives (RO)', count: state.sessionsMeta.length },
        ]
      : [
          { id: 'overview', label: 'Overview' },
          { id: 'assistant', label: 'AI Assistant' },
          { id: 'teachers', label: 'Posts & Teachers', count: state.teachers.length },
          { id: 'students', label: 'Classes & Students', count: state.students.length },
          { id: 'diary', label: 'Class Diary', count: state.diaryEntries.length },
          { id: 'lectures', label: 'Lectures', count: state.lectures.length },
          { id: 'chats', label: 'Student Chats', count: state.chatThreads.length },
          { id: 'mdmphotos', label: 'MDM Photos', count: state.mdmPhotos.length },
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
        <div class="brand-lockup"><img class="brand-mark brand-mark--sm" src="./icons/logo-mark.png" alt="The Learners Group logo" /><div class="brand-wordmark">the learners group</div></div>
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
          <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(state.user.full_name)}</div>
          <div style="font-size:11px;color:var(--bone-faint);">${esc(state.user.post_name)}${isSuperAdmin() ? ' · Supreme' : isHead() ? ' · Head' : ''}</div>
        </div>
      </div>
      <button type="button" class="btn--install" data-install-trigger hidden style="width:100%;">Add to Home Screen</button>
      <button type="button" id="logout-btn" class="btn btn--sm btn--oxblood" style="width:100%;">Sign Out</button>`;

    document.querySelectorAll('[data-nav]').forEach((b) => {
      b.onclick = async () => {
        state.activeView = b.dataset.nav;
        document.getElementById('app-shell').classList.remove('is-mobile-open');
        await loadWorkspaceData(false);
        if (state.activeView === 'operations' && state.routineClassId) await loadRoutineGrid(state.routineClassId);
        render();
      };
    });
    document.getElementById('logout-btn').onclick = async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
      clearSessionState();
      render();
      pollBridgeStatus();
    };
  }

  function renderTopbar() {
    const names = {
      overview: 'Overview', assistant: 'AI Assistant', teachers: 'Posts, Teachers & Accounts',
      students: 'Classes & Students', diary: 'Class Diary (CW / HW)', lectures: 'Class Lectures (YouTube)', chats: '1-to-1 Student Chats',
      mdmphotos: 'MDM Photo Gallery', inspector: 'Inspector Oversight (Read-Only)',
      operations: 'Manual Routine & Operations',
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
        <button type="button" class="btn--theme" data-theme-trigger>Theme</button>
        ${state.schoolCode ? `<span class="chip chip--sand mono">${esc(state.schoolCode)}</span>` : ''}
        <span class="chip chip--soil">Session ${esc(state.currentSession)}</span>
        <span id="topbar-brain-pill" class="chip ${st === 'ready' ? 'chip--chartreuse' : st === 'waking' ? 'chip--terracotta' : 'chip--oxblood'}">
          ${st === 'ready' ? (state.brain.drive_connected ? 'Drive Ready' : 'Server Ready') : 'Waking…'}
        </span>
      </div>`;
    document.getElementById('mobile-menu-btn').onclick = () => document.getElementById('app-shell').classList.add('is-mobile-open');
    document.getElementById('sidebar-scrim').onclick = () => document.getElementById('app-shell').classList.remove('is-mobile-open');
  }

  function renderFooter() {
    document.getElementById('sub-footer').innerHTML = `
      <span>${esc((state.school && state.school.name) || 'WB School')} · Session ${esc(state.currentSession)}</span>
      <span class="row-wrap" style="gap:14px;">
        <a class="footer-link" href="./privacy.html">Privacy policy</a>
        <span class="mono" style="font-size:11px;">Private school portal · Single-device session</span>
      </span>`;
  }

  function renderMain() {
    revokeStaffBlobUrls();
    if (window.WBYTPlayer) window.WBYTPlayer.destroy();
    const main = document.getElementById('app-main');
    if (isInspector()) {
      if (state.activeView === 'diary') renderDiaryStaff(main);
      else if (state.activeView === 'mdmphotos') renderMdmPhotosStaff(main);
      else if (state.activeView === 'pdfs') renderPdfs(main);
      else if (state.activeView === 'sessions') renderSessions(main);
      else renderInspectorOverview(main);
      bindFieldLabels(main);
      return;
    }
    if (state.activeView === 'overview') renderOverview(main);
    else if (state.activeView === 'assistant') renderAssistant(main);
    else if (state.activeView === 'teachers') renderTeachers(main);
    else if (state.activeView === 'students') renderStudents(main);
    else if (state.activeView === 'diary') renderDiaryStaff(main);
    else if (state.activeView === 'lectures') renderLecturesStaff(main);
    else if (state.activeView === 'chats') renderChatsStaff(main);
    else if (state.activeView === 'mdmphotos') renderMdmPhotosStaff(main);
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
          <p class="hero-sub">Session <span class="mono">${esc(state.currentSession)}</span> · Records stored inside your school's Google Drive</p>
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
            <h2 style="font-size:20px;font-weight:500;color:var(--soil);">School setup checklist</h2>
            <p style="font-size:13px;color:var(--soil-soft);margin-top:4px;">${doneCnt} of ${steps.length} setup steps completed (${pct}%)</p>
          </div>
          <button type="button" class="btn btn--sm btn--outline-dark" data-go="teachers">${isSuperAdmin() ? '+ Add faculty' : 'View faculty'}</button>
        </div>
        <div class="checklist-progress-track">
          <div class="checklist-progress-fill" style="transform:scaleX(${(pct / 100).toFixed(3)})"></div>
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
      lo.onclick = () => openConfirmModal(
        'Sign Out All Devices?',
        'This immediately ends every active session across all teachers and devices for this school.',
        'Sign Out All',
        async () => {
          await api('/api/auth/logout-all', { method: 'POST' });
          clearSessionState();
          toast('All devices signed out.', 'ok'); render();
        },
      );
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
            <div><h1 style="font-size:22px;font-weight:500;color:var(--paper);">AI School Assistant</h1><p style="font-size:12.5px;color:var(--bone-soft);">Permission-gated · 19 school tools · Record changes wait for your approval.</p></div>
            <div class="row-wrap">
              <span class="chip chip--lilac">${esc(state.brain.model_name || 'AI ready')}</span>
              <button type="button" id="chat-clear" class="btn btn--sm btn--oxblood">Clear</button>
            </div>
          </div>
          <div id="chat-log" class="chat-log">
            ${state.chatMessages.length === 0 ? '<div class="msg msg--sys">Ask read questions freely. Proposed database changes appear on the right for approval.</div>' : state.chatMessages.map((m) => `<div class="msg ${m.role === 'user' ? 'msg--user' : 'msg--bot'}">${m.role === 'user' ? esc(m.content) : renderChatMarkdown(m.content)}</div>`).join('')}
          </div>
          <form id="chat-form" class="row-wrap" style="flex-wrap:nowrap;">
            <input id="chat-input" class="input" placeholder="Ask a question or request a report" required />
            ${splitCta('Send', 'chartreuse', 'type="submit" id="chat-send-btn"')}
          </form>
        </div>

        <div class="stack-md">
          <div class="surface surface-terracotta stack-sm">
            <div class="row-between"><strong>Pending AI Approvals</strong><span class="chip chip--soil">${state.pendingApprovals.length}</span></div>
            ${state.pendingApprovals.length === 0
              ? '<p style="font-size:12.5px;">No pending database changes.</p>'
              : state.pendingApprovals.map((p) => {
                  const rowsHtml = Object.entries(p.args || {}).map(([k, v]) => `<div><span style="opacity:0.72;">${esc(humanLabel(k))}:</span> <strong>${esc(formatCellValue(v))}</strong></div>`).join('');
                  const isReplace = p.tool === 'generate_master_routine';
                  return `
                  <div class="surface surface-paper stack-xs" style="padding:16px;">
                    <div class="row-between" style="gap:8px;">
                      <strong style="font-size:13px;">${esc(humanLabel(p.tool || 'action'))}</strong>
                      ${p.is_override ? '<span class="chip chip--terracotta">Emergency override</span>' : ''}
                    </div>
                    ${isReplace ? '<div class="notice-box notice-box--warn" style="font-size:12px;padding:8px 12px;">Replaces the existing routine for the selected classes.</div>' : ''}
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
            ${state.toolTrace.length === 0 ? '<p style="font-size:12.5px;color:var(--soil-soft);">No calls yet.</p>' : state.toolTrace.map((t) => `<div class="trace-item"><strong>${esc(humanLabel(t.tool))}</strong><div style="font-size:12px;color:var(--soil-soft);">${esc(t.summary || '')}</div></div>`).join('')}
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
      b.onclick = () => withBusy(b, async () => {
        try {
          const res = await api(`/api/ai/approve/${encodeURIComponent(b.dataset.approve)}`, { method: 'POST' });
          state.pendingApprovals = state.pendingApprovals.filter((x) => x.proposal_id !== b.dataset.approve);
          state.chatMessages.push({ role: 'assistant', content: summarizeToolResult(res.tool, res.result) });
          (res.generated_files || []).forEach((fn) => { const base = fn.split(/[\\/]/).pop(); if (base && !state.sessionPdfs.includes(base)) state.sessionPdfs.unshift(base); });
          const ok = !(res.result && (res.result.status === 'error' || res.result.status === 'infeasible'));
          state.toolTrace = state.toolTrace.map((t) => (t.tool === res.tool && /waiting for your approval/i.test(String(t.summary || ''))) ? { ...t, ok, summary: ok ? 'Approved & applied.' : (res.result.error || 'Could not apply.') } : t);
          toast(ok ? `Applied ${humanLabel(res.tool)}.` : `${humanLabel(res.tool)} failed: ${res.result.error || 'see chat'}`, ok ? 'ok' : 'err');
          await loadWorkspaceData(); renderAssistant(main);
        } catch (e) {
          toast(e.message, 'err');
          if (e.status === 410 || e.status === 404) {
            state.pendingApprovals = state.pendingApprovals.filter((x) => x.proposal_id !== b.dataset.approve);
            renderAssistant(main);
          }
        }
      });
    });
    main.querySelectorAll('[data-cancel]').forEach((b) => {
      b.onclick = () => withBusy(b, async () => {
        try {
          await api(`/api/ai/cancel/${encodeURIComponent(b.dataset.cancel)}`, { method: 'POST' });
          const cancelled = state.pendingApprovals.find((x) => x.proposal_id === b.dataset.cancel);
          state.pendingApprovals = state.pendingApprovals.filter((x) => x.proposal_id !== b.dataset.cancel);
          if (cancelled) {
            state.toolTrace = state.toolTrace.map((t) => (t.tool === cancelled.tool && /waiting for your approval/i.test(String(t.summary || ''))) ? { ...t, summary: 'Cancelled by user.' } : t);
          }
          toast('Cancelled proposed AI change.', 'ok'); renderAssistant(main);
        } catch (e) { toast(e.message, 'err'); }
      });
    });
    document.getElementById('chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const inp = document.getElementById('chat-input');
      const text = inp.value.trim();
      if (!text) return;
      const priorHistory = state.chatMessages.slice(-6);
      state.chatMessages.push({ role: 'user', content: text });
      inp.value = '';
      renderAssistant(main);
      const logNow = document.getElementById('chat-log');
      if (logNow) {
        const hexSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></svg>';
        const wait = document.createElement('div');
        wait.className = 'msg msg--bot msg--thinking';
        wait.setAttribute('role', 'status');
        wait.setAttribute('aria-label', 'AI is thinking');
        wait.innerHTML = `<span class="ai-hex-loader" aria-hidden="true"><span class="ai-hex ai-hex--1">${hexSvg}</span><span class="ai-hex ai-hex--2">${hexSvg}</span><span class="ai-hex ai-hex--3">${hexSvg}</span></span>`;
        logNow.appendChild(wait);
        logNow.scrollTop = logNow.scrollHeight;
      }
      // Re-select newly rendered button AFTER renderAssistant() so double-submits stay locked!
      const liveSendBtn = document.getElementById('chat-send-btn');
      await withBusy(liveSendBtn, async () => {
        try {
          const res = await api('/api/ai/chat', { method: 'POST', quietLoader: true, body: JSON.stringify({ message: text, history: priorHistory }) });
          state.chatMessages.push({ role: 'assistant', content: res.reply });
          state.toolTrace = res.tool_trace || [];
          (res.pending_approvals || []).forEach((p) => state.pendingApprovals.unshift(p));
          (res.generated_files || []).forEach((fn) => { const base = fn.split(/[\\/]/).pop(); if (base && !state.sessionPdfs.includes(base)) state.sessionPdfs.unshift(base); });
          await loadWorkspaceData(true, true);
        } catch (err) { state.chatMessages.push({ role: 'assistant', content: `Error: ${err.message}` }); }
        renderAssistant(main);
      });
    };
  }

  // ==========================================================================
  // VIEW 3: POSTS, TEACHERS & ADMIN FULL ACCOUNT CONTROL
  // ==========================================================================
  function csvCell(val) {
    let s = val == null ? '' : (Array.isArray(val) ? val.join(', ') : (typeof val === 'object' ? JSON.stringify(val) : String(val)));
    // Mitigate CSV formula injection in Excel/Sheets (including leading whitespace/newlines!)
    if (/^[\s\t\r\n]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  function exportCsv(filename, headers, rows) {
    const lines = [headers.map(csvCell).join(',')];
    (rows || []).forEach((r) => lines.push(r.map(csvCell).join(',')));
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 5000);
    toast(`Exported ${a.download}`, 'ok');
  }

  function printTable(title, headers, rows) {
    const win = window.open('', '_blank', 'width=1024,height=720');
    if (!win) { toast('Allow pop-ups to print tables.', 'err'); return; }
    const ths = headers.map((h) => `<th>${esc(h)}</th>`).join('');
    const trs = (rows || []).map((r) => `<tr>${r.map((c) => `<td>${esc(c == null ? '' : (Array.isArray(c) ? c.join(', ') : (typeof c === 'object' ? JSON.stringify(c) : c)))}</td>`).join('')}</tr>`).join('');
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;padding:20px;color:#111}
      h1{font-size:18px;margin:0 0 4px}p{font-size:12px;color:#555;margin:0 0 14px}
      table{width:100%;border-collapse:collapse;font-size:12px}
      th,td{border:1px solid #bbb;padding:6px 8px;text-align:left;vertical-align:top}
      th{background:#eee;font-weight:600}
      @media print{button{display:none}}</style></head><body>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div><h1>${esc(title)}</h1><p>${esc((state.school && state.school.name) || 'The Learners Group')} · Session ${esc(state.currentSession)} · ${esc(todayIstIso())}</p></div>
        <button id="wb-prt-btn" style="padding:6px 14px;cursor:pointer;">Print</button>
      </div>
      <table><thead><tr>${ths}</tr></thead><tbody>${trs || `<tr><td colspan="${headers.length}">No rows.</td></tr>`}</tbody></table></body></html>`);
    win.document.close();
    try { win.opener = null; } catch (_) {}
    try {
      const pbtn = win.document.getElementById('wb-prt-btn');
      if (pbtn) pbtn.addEventListener('click', () => win.print());
      setTimeout(() => { try { win.print(); } catch (_) {} }, 250);
    } catch (_) {}
  }

  function downloadSampleCsv(kind) {
    if (kind === 'students') {
      exportCsv('sample_students_import.csv',
        ['class_name', 'section', 'roll_no', 'name', 'banglar_shiksha_id', 'guardian_phone'],
        [
          ['Class IX', 'A', '1', 'Aarav Sen', 'BS123456', '9876500001'],
          ['Class IX', 'A', '2', 'Riya Das', '', '9876500002'],
          ['Class 11', 'Science', '3', 'Sourav Roy', '', '9876500003'],
        ]);
    } else {
      exportCsv('sample_teachers_import.csv',
        ['name', 'short_code', 'designation', 'subjects', 'username', 'password', 'phone', 'max_periods_per_week'],
        [
          ['Ananya Ghosh', 'AG', 'Assistant Teacher', 'Mathematics, Physics', 'ananya_g', 'TeacherPass1!', '9876501111', '28'],
          ['Ratan Bose', 'RB', 'Assistant Teacher', 'English', 'ratan_b', 'TeacherPass2!', '9876502222', '26'],
        ]);
    }
  }

  function downloadStudentsXlsxTemplate(classId, classLabel) {
    const slug = classLabel ? String(classLabel).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') : 'all_sections';
    const path = classId
      ? `/api/students/bulk-template?class_id=${encodeURIComponent(classId)}`
      : '/api/students/bulk-template';
    return downloadAuthBlob(path, `students_template_${slug}.xlsx`);
  }

  function openBulkImportModal(kind, onDone, opts = {}) {
    const old = document.getElementById('wbs-bulk-backdrop');
    if (old) old.remove();
    const isStu = kind === 'students';
    const targetClassId = opts && opts.classId ? String(opts.classId) : '';
    const targetClassLabel = opts && opts.classLabel ? String(opts.classLabel) : '';
    const isCTOnly = isStu && !isHead();
    const endpoint = isStu ? '/api/students/bulk-import' : '/api/teachers/bulk-import';
    const heading = isStu
      ? `Bulk Import Students${targetClassLabel ? ` — ${targetClassLabel}` : ''} (.xlsx / .csv)`
      : 'Bulk Import Teachers (.xlsx / .csv)';
    const subCopy = isStu
      ? (isCTOnly
        ? `Up to 500 rows (.xlsx or .csv). Class Teacher mode: only rows for ${targetClassLabel || 'your assigned section(s)'} are allowed (other sections are blocked). Every student ALWAYS gets default password learner1234.`
        : 'Up to 500 rows (.xlsx or .csv). Duplicates skipped; missing Class & Section auto-created; every student ALWAYS gets default password learner1234 (any password column is ignored).')
      : 'Up to 500 rows (.csv or .xlsx). Duplicates skipped; explicit password (min 8 chars) required for every teacher.';

    const wrap = document.createElement('div');
    wrap.id = 'wbs-bulk-backdrop';
    wrap.className = 'theme-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', isStu ? 'Bulk import students' : 'Bulk import teachers');
    wrap.innerHTML = `
      <div class="theme-dialog" style="max-width:780px;gap:14px;">
        <div class="row-between" style="align-items:flex-start;gap:12px;">
          <div>
            <h2 style="font-size:20px;font-weight:600;color:var(--soil);margin:0;">${esc(heading)}</h2>
            <p style="font-size:12.5px;color:var(--soil-soft);margin:4px 0 0;">${esc(subCopy)}</p>
          </div>
          <button type="button" class="btn btn--sm btn--outline-dark" id="bi-close" style="flex-shrink:0;">Close</button>
        </div>
        <div id="bi-wake" class="notice-box" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <span>Waking school server… If idle for 15+ min, the first wake-up takes ~30–50 s.</span>
          <span class="chip chip--sand" id="bi-wake-chip">Checking…</span>
        </div>
        <div class="row-wrap" style="justify-content:space-between;">
          <input id="bi-file" class="input" type="file" accept=".csv,.xlsx" style="max-width:340px;" />
          <div class="row-wrap">
            <button type="button" class="btn btn--sm btn--outline-dark" id="bi-tpl">${isStu ? (targetClassLabel ? `Template .xlsx (${esc(targetClassLabel)})` : 'Excel Template (.xlsx)') : 'Sample CSV Template'}</button>
            <button type="button" class="btn btn--sm btn--soil" id="bi-prev">Preview Import</button>
          </div>
        </div>
        <div id="bi-err" class="notice-box" role="alert" hidden></div>
        <div id="bi-preview" class="stack-sm"></div>
        <div class="row-wrap" style="justify-content:flex-end;border-top:1px solid var(--soil-stroke);padding-top:12px;">
          <button type="button" class="btn btn--sm btn--outline-dark" id="bi-cancel">Cancel</button>
          <button type="button" class="btn btn--sm btn--chartreuse" id="bi-commit" disabled>Confirm &amp; Import</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);

    const wakeCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const wakeTimer = wakeCtrl ? setTimeout(() => { try { wakeCtrl.abort(); } catch (_) {} }, 65000) : null;
    const close = () => {
      if (wakeTimer) clearTimeout(wakeTimer);
      if (wakeCtrl) { try { wakeCtrl.abort(); } catch (_) {} }
      document.removeEventListener('keydown', onKey);
      wrap.remove();
    };
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) close(); });
    wrap.querySelector('#bi-close').onclick = close;
    wrap.querySelector('#bi-cancel').onclick = close;
    wrap.querySelector('#bi-tpl').onclick = async () => {
      if (!isStu) { downloadSampleCsv(kind); return; }
      try {
        await downloadStudentsXlsxTemplate(targetClassId, targetClassLabel);
        toast('Excel template downloaded.', 'ok');
      } catch (ex) {
        errEl.textContent = ex.message || 'Could not download Excel template.';
        errEl.hidden = false;
      }
    };

    const wakeEl = wrap.querySelector('#bi-wake');
    const wakeChip = wrap.querySelector('#bi-wake-chip');
    // Pre-warm Render Free server silently as soon as modal opens
    (async () => {
      const tStart = Date.now();
      try {
        const resp = await fetch(`${BRIDGE_URL}/api/health`, { cache: 'no-store', signal: wakeCtrl ? wakeCtrl.signal : undefined });
        if (!document.body.contains(wrap)) return;
        const sec = ((Date.now() - tStart) / 1000).toFixed(1);
        if (resp.ok) {
          wakeEl.className = 'notice-box notice-box--ok';
          wakeEl.firstElementChild.textContent = isStu
            ? `Server awake (${sec}s) · Ready! 40 students import in ~3–6 s (1-hash batch, password: learner1234).`
            : `Server awake (${sec}s) · Ready to validate and import teachers.`;
          wakeChip.className = 'chip chip--chartreuse';
          wakeChip.textContent = 'Ready';
        } else {
          wakeEl.firstElementChild.textContent = 'Server is still waking up (~30–50 s if idle). You can retry Preview in a moment.';
          wakeChip.textContent = 'Waking';
        }
      } catch (_) {
        if (!document.body.contains(wrap)) return;
        wakeEl.firstElementChild.textContent = 'Server is waking up from sleep (~30–50 s). Wait a few seconds before clicking Preview Import.';
        wakeChip.className = 'chip chip--terracotta';
        wakeChip.textContent = 'Cold start';
      } finally {
        if (wakeTimer) clearTimeout(wakeTimer);
      }
    })();

    const fileEl = wrap.querySelector('#bi-file');
    const errEl = wrap.querySelector('#bi-err');
    const prevEl = wrap.querySelector('#bi-preview');
    const commitBtn = wrap.querySelector('#bi-commit');
    const prevBtn = wrap.querySelector('#bi-prev');

    const renderSummary = (res) => {
      const autoCls = (res.auto_created_classes || []).length
        ? `<div class="notice-box notice-box--ok">Auto-created Class/Sections: <strong>${esc(res.auto_created_classes.join(', '))}</strong></div>`
        : '';
      const pwIgnored = res.password_column_ignored
        ? `<div class="notice-box">Password column detected and <strong>ignored</strong> — every imported student receives default password <strong>learner1234</strong>.</div>`
        : '';
      const timeChip = typeof res.elapsed_ms === 'number'
        ? `<span class="chip chip--lilac">${(res.elapsed_ms / 1000).toFixed(res.elapsed_ms < 1000 ? 2 : 1)}s</span>`
        : '';
      const validHtml = (res.valid || []).length
        ? `<div class="table-wrap" style="max-height:200px;overflow-y:auto;"><table class="data-table"><thead><tr>${isStu ? '<th>Row</th><th>Class</th><th>Roll</th><th>Name</th><th>Auto ID</th><th>Password</th>' : '<th>Row</th><th>Name</th><th>Code</th><th>Post</th><th>Username</th><th>Subjects</th>'}</tr></thead><tbody>${res.valid.slice(0, 100).map((r) => isStu
            ? `<tr><td class="mono">${r.row}</td><td>${esc(r.class_label)}</td><td class="tabular">${r.roll_no}</td><td>${esc(r.name)}</td><td class="mono">${esc(r.student_uid)}</td><td class="mono">${esc(r.password_mode)}</td></tr>`
            : `<tr><td class="mono">${r.row}</td><td>${esc(r.name)}</td><td class="mono">${esc(r.short_code)}</td><td>${esc(r.post_name)}</td><td class="mono">${esc(r.username)}</td><td>${esc(r.subjects)}</td></tr>`).join('')}</tbody></table></div>`
        : '';
      const skipHtml = (res.skipped || []).length
        ? `<div style="font-size:12.5px;font-weight:600;color:var(--soil);">Skipped / Blocked (${res.skipped_count})</div><div class="table-wrap" style="max-height:160px;overflow-y:auto;"><table class="data-table"><thead><tr><th>Row</th><th>Name</th><th>Reason</th></tr></thead><tbody>${res.skipped.slice(0, 100).map((r) => `<tr><td class="mono">${r.row}</td><td>${esc(r.name)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</tbody></table></div>`
        : '';
      prevEl.innerHTML = `
        <div class="row-wrap">
          <span class="chip chip--sand">Total: ${res.total_rows}</span>
          <span class="chip chip--chartreuse">${res.dry_run ? 'Ready to Import' : 'Imported'}: ${res.dry_run ? res.valid_count : res.imported_count}</span>
          <span class="chip ${res.skipped_count ? 'chip--oxblood' : 'chip--lilac'}">Skipped: ${res.skipped_count}</span>
          ${timeChip}
        </div>
        ${pwIgnored}${autoCls}${validHtml}${skipHtml}`;
    };

    const callImport = async (isDry) => {
      errEl.hidden = true;
      const f = fileEl.files && fileEl.files[0];
      if (!f) { errEl.textContent = 'Select a .xlsx or .csv file first.'; errEl.hidden = false; return; }
      const fd = new FormData();
      fd.append('file', f);
      fd.append('dry_run', isDry ? '1' : '0');
      if (isStu && targetClassId) fd.append('class_id', targetClassId);
      const res = await api(endpoint, { method: 'POST', body: fd });
      renderSummary(res);
      if (isDry) {
        commitBtn.disabled = !(res.valid_count > 0);
        commitBtn.textContent = res.valid_count > 0 ? `Confirm & Import ${res.valid_count} Row(s)` : 'Confirm & Import';
      } else {
        commitBtn.disabled = true;
        const secTxt = typeof res.elapsed_ms === 'number' ? ` in ${(res.elapsed_ms / 1000).toFixed(1)}s` : '';
        toast(`Imported ${res.imported_count} ${isStu ? 'student(s)' : 'teacher(s)'}${secTxt} (${res.skipped_count} skipped).`, 'ok');
        if (typeof onDone === 'function') {
          try { await onDone(); } catch (refreshErr) { toast('Import saved — click Refresh to reload the list.', 'ok'); }
        }
      }
    };

    fileEl.onchange = () => { commitBtn.disabled = true; commitBtn.textContent = 'Confirm & Import'; prevEl.innerHTML = ''; errEl.hidden = true; };
    prevBtn.onclick = () => withBusy(prevBtn, async () => {
      try { await callImport(true); }
      catch (ex) {
        const msg = ex && (ex.status === 502 || ex.status === 503 || /failed to fetch/i.test(ex.message || ''))
          ? 'Server is waking up from sleep (~30–50 s on Render Free). Wait a few seconds and click Preview Import again.'
          : (ex.message || 'Preview failed.');
        errEl.textContent = msg; errEl.hidden = false;
      }
    });
    commitBtn.onclick = () => withBusy(commitBtn, async () => {
      try { await callImport(false); }
      catch (ex) {
        const msg = ex && (ex.status === 502 || ex.status === 503 || /failed to fetch/i.test(ex.message || ''))
          ? 'Server is waking up from sleep (~30–50 s on Render Free). Please wait a few seconds and retry.'
          : (ex.message || 'Import failed.');
        errEl.textContent = msg; errEl.hidden = false;
      }
    });
  }

  function renderTeachers(main) {
    const sup = isSuperAdmin();
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between">
          <div><h1 style="font-size:22px;font-weight:600;color:var(--paper);">Posts &amp; Teachers</h1><p style="font-size:12.5px;color:var(--bone-soft);">Admin is supreme non-teaching head. Add custom posts or safely archive unused ones.</p></div>
          <span class="chip chip--lilac">${state.posts.length} posts</span>
        </div>
        <div class="row-wrap">
          ${state.posts.map((p) => `<span class="chip ${p.is_super_admin ? 'chip--chartreuse' : p.is_head_role ? 'chip--terracotta' : 'chip--paper'}">${esc(p.name)}${sup && !p.is_super_admin ? ` <button type="button" data-del-post="${p.id}" aria-label="Archive ${esc(p.name)} post" style="margin-left:4px;font-weight:600;">×</button>` : ''}</span>`).join('')}
        </div>
        ${sup ? `<form id="add-post-form" class="row-wrap"><input id="np-name" class="input" style="max-width:250px;height:36px;" required placeholder="New custom post" /><button type="submit" class="btn btn--sm btn--chartreuse">+ Create Post</button></form>` : ''}
      </div>

      <div class="surface surface-moss stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:8px;">
          <h2 style="font-size:20px;font-weight:600;">Teachers &amp; Subjects Roster</h2>
          <div class="row-wrap">
            ${isSuperAdmin() ? '<button type="button" id="t-bulk-btn" class="btn btn--sm btn--chartreuse">Bulk Import (Admin)</button>' : ''}
            <button type="button" id="t-csv-btn" class="btn btn--sm btn--outline">Export CSV</button>
            <button type="button" id="t-print-btn" class="btn btn--sm btn--outline">Print</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Teacher</th><th>Subjects Taught</th><th>Post</th><th>Code</th><th>Account</th><th>Photo</th>${sup ? '<th>Profile</th>' : ''}</tr></thead>
            <tbody>
              ${state.teachers.length === 0 ? `<tr><td colspan="${sup ? 7 : 6}" style="color:var(--bone-soft);">No teachers added yet.</td></tr>` : state.teachers.map((t) => `
                <tr>
                  <td><strong>${esc(t.name)}</strong>${t.login_username ? `<div class="mono" style="font-size:11px;color:var(--bone-faint);">${esc(t.login_username)}</div>` : ''}</td>
                  <td><div class="row-wrap">${(t.subjects || []).map((s) => `<span class="chip chip--sand">${esc(s)}</span>`).join('')}</div></td>
                  <td><span class="chip chip--lilac">${esc(t.designation)}</span></td>
                  <td class="mono">${esc(t.short_code)}</td>
                  <td><span class="chip ${t.account_active ? 'chip--chartreuse' : 'chip--oxblood'}">${t.account_active ? 'Active' : 'Disabled'}</span></td>
                  <td><span class="chip ${t.photo_uploaded ? 'chip--chartreuse' : 'chip--oxblood'}">${t.photo_uploaded ? 'Yes' : 'Missing'}</span></td>
                  ${sup ? `<td><button type="button" class="btn btn--sm btn--outline" data-t-edit="${t.id}" data-t-name="${esc(t.name)}" data-t-subs="${esc((t.subjects || []).join(', '))}" data-t-max="${t.max_periods_per_week || 28}" data-t-phone="${esc(t.phone || '')}">Edit Profile</button></td>` : ''}
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>

      ${sup ? `
        <div class="surface surface-paper stack-md">
          <div class="row-between"><h2 style="font-size:19px;font-weight:600;color:var(--soil);">Add Teacher / HM / TIC &amp; Mandatory Account</h2><span class="chip chip--soil">Admin Only</span></div>
          <form id="add-t-form" class="stack-sm">
            <div class="grid-3">
              <div class="field"><label>Full Name *</label><input id="t-name" class="input" required /></div>
              <div class="field"><label>Short Code *</label><input id="t-code" class="input mono" required maxlength="6" /></div>
              <div class="field"><label>Post *</label><select id="t-post" class="select">${state.posts.filter((p) => !p.is_super_admin && !p.is_inspector).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}</select></div>
            </div>
            <div class="grid-3">
              <div class="field"><label>Subjects (comma-separated) *</label><input id="t-subs" class="input" required placeholder="Mathematics, Physical Science" /></div>
              <div class="field"><label>Max Periods / Wk</label><input id="t-max" class="input" type="number" min="1" max="48" value="28" /></div>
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

        <div class="surface surface-paper stack-sm">
          <div class="row-between"><h2 style="font-size:18px;font-weight:600;color:var(--soil);">Add inspector account (SI / DI — read-only)</h2><span class="chip chip--lilac">Non-teaching</span></div>
          <form id="add-insp-form" class="grid-4">
            <div class="field"><label>Role *</label><select id="insp-post" class="select"><option value="SI">SI (Sub-Inspector)</option><option value="DI">DI (District Inspector)</option></select></div>
            <div class="field"><label>Full name *</label><input id="insp-name" class="input" required placeholder="District Inspector" /></div>
            <div class="field"><label>Username *</label><input id="insp-user" class="input mono" required minlength="3" placeholder="di_office" /></div>
            <div class="field"><label>Password (min 8) *</label><input id="insp-pass" class="input" type="password" required minlength="8" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Create Inspector', 'soil', 'type="submit"')}</div>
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

    const tBulk = document.getElementById('t-bulk-btn');
    if (tBulk) tBulk.onclick = () => openBulkImportModal('teachers', async () => { await loadWorkspaceData(); renderTeachers(main); });
    const tCsv = document.getElementById('t-csv-btn');
    const teacherExportData = () => ({
      headers: ['Name', 'Short Code', 'Post', 'Subjects', 'Username', 'Phone', 'Max Periods/Week'],
      rows: state.teachers.map((t) => [t.name, t.short_code, t.designation, (t.subjects || []).join(', '), t.login_username || '', t.phone || '', t.max_periods_per_week || '']),
    });
    if (tCsv) tCsv.onclick = () => { const d = teacherExportData(); exportCsv(`teachers_${state.currentSession}.csv`, d.headers, d.rows); };
    const tPrt = document.getElementById('t-print-btn');
    if (tPrt) tPrt.onclick = () => { const d = teacherExportData(); printTable('Teachers Roster', d.headers, d.rows); };

    const inspF = document.getElementById('add-insp-form');
    if (inspF) inspF.onsubmit = async (e) => {
      e.preventDefault();
      const btn = inspF.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        try {
          const res = await api('/api/inspectors', {
            method: 'POST',
            body: JSON.stringify({
              post_name: document.getElementById('insp-post').value,
              full_name: document.getElementById('insp-name').value.trim(),
              username: document.getElementById('insp-user').value.trim(),
              password: document.getElementById('insp-pass').value,
            }),
          });
          toast(`Created ${res.post_name} read-only login (${res.username}).`, 'ok');
          await loadWorkspaceData(); renderTeachers(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    const pf = document.getElementById('add-post-form');
    if (pf) pf.onsubmit = async (e) => {
      e.preventDefault();
      const btn = pf.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        try { await api('/api/posts', { method: 'POST', body: JSON.stringify({ name: document.getElementById('np-name').value.trim() }) }); await loadWorkspaceData(); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    main.querySelectorAll('[data-del-post]').forEach((b) => {
      b.onclick = () => openConfirmModal(
        'Archive Post?',
        'This safely hides the post while keeping historical records intact.',
        'Archive Post',
        async () => {
          await api(`/api/posts/${b.dataset.delPost}`, { method: 'DELETE' });
          await loadWorkspaceData(); renderTeachers(main);
        },
      );
    });
    const tf = document.getElementById('add-t-form');
    if (tf) tf.onsubmit = async (e) => {
      e.preventDefault();
      const btn = tf.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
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
        try { await api('/api/teachers', { method: 'POST', body: fd }); await loadWorkspaceData(); toast('Teacher and login account saved.', 'ok'); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    main.querySelectorAll('[data-t-edit]').forEach((b) => {
      b.onclick = () => openModal({
        title: `Edit Profile: ${b.dataset.tName}`,
        description: 'Updates subjects, weekly cap, and phone without resetting password or signing out this teacher.',
        fields: [
          { name: 'subjects', label: 'Subjects (comma-separated) *', value: b.dataset.tSubs, required: true },
          { name: 'max_periods_per_week', label: 'Max Periods / Wk (1–48) *', type: 'number', value: b.dataset.tMax, required: true },
          { name: 'phone', label: 'Phone', value: b.dataset.tPhone, mono: true },
        ],
        submitLabel: 'Save Profile',
        onSubmit: async (vals) => {
          const fd = new FormData();
          fd.append('subjects', vals.subjects.trim());
          fd.append('max_periods_per_week', String(vals.max_periods_per_week || '28'));
          fd.append('phone', (vals.phone || '').trim());
          await api(`/api/teachers/${b.dataset.tEdit}`, { method: 'PATCH', body: fd });
          await loadWorkspaceData(); toast('Teacher profile updated.', 'ok'); renderTeachers(main);
        },
      });
    });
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
        const targetUser = state.users.find((x) => Number(x.id) === Number(b.dataset.uPost));
        const curPost = targetUser ? state.posts.find((p) => p.name === targetUser.post_name) : null;
        const isTargetInspector = curPost ? !!curPost.is_inspector : (targetUser && ['SI', 'DI'].includes(String(targetUser.post_name).toUpperCase()));
        const opts = state.posts
          .filter((p) => !p.is_super_admin && (isTargetInspector ? !!p.is_inspector : !p.is_inspector))
          .map((p) => ({ value: p.name, label: p.name }));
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
      b.onclick = () => withBusy(b, async () => {
        try { await api(`/api/users/${b.dataset.uRestore}`, { method: 'PATCH', body: JSON.stringify({ is_active: true }) }); await loadWorkspaceData(); toast(`Restored ${b.dataset.uname}.`, 'ok'); renderTeachers(main); } catch (ex) { toast(ex.message, 'err'); }
      });
    });
    main.querySelectorAll('[data-u-arch]').forEach((b) => {
      b.onclick = () => openConfirmModal(
        `Archive ${b.dataset.uname}?`,
        'Login is disabled immediately and the teacher is hidden from active rosters. All past attendance, marks, and Audit Log history stay preserved forever.',
        'Archive Safely',
        async () => {
          await api(`/api/users/${b.dataset.uArch}`, { method: 'DELETE' });
          await loadWorkspaceData(); toast('Account archived safely.', 'ok'); renderTeachers(main);
        },
      );
    });
  }

  // ==========================================================================
  // VIEW 4: CLASSES, SECTIONS (1 CT per section), STUDENTS, REMARKS & PROMOTION
  // ==========================================================================
  function renderStudents(main) {
    const canBulkAny = isHead() || !!(state.user && (state.user.ct_class_ids || []).length > 0);
    const filtered = state.selectedClassFilter
      ? state.students.filter((s) => String(s.class_id) === String(state.selectedClassFilter))
      : state.students;

    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between"><h1 style="font-size:22px;font-weight:600;color:var(--paper);">Classes &amp; Sections (1 CT per Section)</h1><span class="chip chip--lilac">${state.classes.length} sections</span></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Class-Section</th><th>Room</th><th>Class Teacher (CT)</th><th>Next Class (Promotion)</th><th>Students</th>${canBulkAny ? '<th>Excel Template / Upload</th>' : ''}</tr></thead>
            <tbody>
              ${state.classes.length === 0 ? `<tr><td colspan="${canBulkAny ? 6 : 5}" style="color:var(--bone-soft);">No classes yet.</td></tr>` : state.classes.map((c) => {
                const canSecBulk = isHead() || isCTOf(c.id);
                const lbl = `${c.class_name}-${c.section}`;
                return `
                <tr>
                  <td><strong>${esc(lbl)}</strong></td>
                  <td class="mono">${esc(c.room_no || '—')}</td>
                  <td>${c.class_teacher_name ? `<span class="chip chip--chartreuse">${esc(c.class_teacher_name)} (${esc(c.class_teacher_code)})</span>` : '<span class="chip chip--oxblood">Unassigned</span>'}</td>
                  <td><span class="chip chip--sand">${esc(c.next_class_label || 'Passed Out')}</span></td>
                  <td class="tabular">${c.student_count}</td>
                  ${canBulkAny ? `<td>${canSecBulk ? `<div class="row-wrap" style="flex-wrap:nowrap;gap:6px;"><button type="button" class="btn btn--sm btn--outline" data-sec-tpl="${c.id}" data-sec-lbl="${esc(lbl)}">Template (.xlsx)</button><button type="button" class="btn btn--sm btn--chartreuse" data-sec-bulk="${c.id}" data-sec-lbl="${esc(lbl)}">Bulk Upload</button></div>` : '<span style="font-size:11.5px;opacity:0.5;">Own CT / Head</span>'}</td>` : ''}
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${isHead() ? `
          <form id="cls-form" class="grid-4" style="padding-top:8px;">
            <div class="field"><label>Class Name *</label><input id="c-name" class="input" required placeholder="Class V" /></div>
            <div class="field"><label>Section *</label><input id="c-sec" class="input" value="A" required maxlength="12" placeholder="A, Science, Arts" /></div>
            <div class="field"><label>Class Teacher (CT)</label><select id="c-ct" class="select"><option value="">-- Select CT --</option>${state.teachers.map((t) => `<option value="${t.id}">${esc(t.name)} (${esc(t.short_code)})</option>`).join('')}</select></div>
            <div class="field"><label>Next class</label><select id="c-next-sel" class="select"><option value="Passed Out">Passed Out</option>${state.classes.map((c) => { const lbl = `${c.class_name}-${c.section}`; return `<option value="${esc(lbl)}">${esc(lbl)}</option>`; }).join('')}<option value="__custom__">Custom / Stream</option></select><input id="c-next-custom" class="input" style="margin-top:8px;display:none;" placeholder="Class VI-A or Class XII-Sci-A" /></div>
            <div class="field"><label>Room No</label><input id="c-room" class="input" placeholder="Room 101" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Save Section', 'chartreuse', 'type="submit"')}</div>
          </form>` : ''}
      </div>

      <div class="surface surface-paper stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:8px;">
          <h2 style="font-size:20px;font-weight:600;color:var(--soil);">Students Directory, Remarks &amp; Promotion</h2>
          <div class="row-wrap">
            ${canBulkAny ? '<button type="button" id="stu-bulk-btn" class="btn btn--sm btn--chartreuse">Bulk Import CSV / Excel</button>' : ''}
            <button type="button" id="stu-csv-btn" class="btn btn--sm btn--outline-dark">Export CSV</button>
            <button type="button" id="stu-print-btn" class="btn btn--sm btn--outline-dark">Print</button>
            ${isHead() ? `<button type="button" id="stu-arch-toggle" class="btn btn--sm btn--outline-dark">${state.showArchivedStudents ? 'Hide Archived / TC' : 'Show Archived / TC'}</button>` : ''}
            <select id="stu-cls-filter" class="select" aria-label="Filter students by class" style="max-width:220px;height:36px;">
              <option value="">All Classes &amp; Sections</option>
              ${state.classes.map((c) => `<option value="${c.id}" ${String(state.selectedClassFilter) === String(c.id) ? 'selected' : ''}>${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Roll</th><th>Name</th><th>Section</th><th>Student login</th><th>Banglar Shiksha</th><th>Guardian phone</th><th>Promotion (CT pick)</th><th>Remarks</th>${isHead() ? '<th>Actions</th>' : ''}</tr></thead>
            <tbody>
              ${filtered.length === 0 ? `<tr><td colspan="${isHead() ? 9 : 8}">No students added yet.</td></tr>` : filtered.map((s) => {
                const isActive = s.is_active !== 0 && s.is_active !== false;
                const isOwnCT = isCTOf(s.class_id);
                const canDecide = isActive && (isHead() || isOwnCT);
                const canSeeCreds = isHead() || isOwnCT;
                return `
                  <tr style="${isActive ? '' : 'opacity:0.65;'}">
                    <td class="tabular"><strong>${s.roll_no}</strong></td>
                    <td><strong>${esc(s.name)}</strong>${isActive ? '' : ' <span class="chip chip--oxblood" style="height:18px;font-size:9.5px;padding:0 6px;">Archived</span>'}</td>
                    <td><span class="chip chip--soil">${esc(s.class_name)}-${esc(s.section)}</span></td>
                    <td class="mono" style="font-size:11.5px;">
                      ${canSeeCreds && s.student_uid
                        ? `<div><strong>${esc(s.student_uid)}</strong></div><div style="opacity:0.8;">${esc(s.student_password || '—')}</div>${isActive && isOwnCT ? `<button type="button" class="btn btn--sm btn--outline-dark" style="margin-top:4px;font-size:10.5px;padding:2px 8px;" data-stpw="${s.id}" data-stname="${esc(s.name)}" data-stuid="${esc(s.student_uid)}">Change PW</button>` : ''}`
                        : '<span style="opacity:0.45;">Hidden</span>'}
                    </td>
                    <td class="mono" style="font-size:12px;">${esc(s.banglar_shiksha_id || '—')}</td>
                    <td class="mono" style="font-size:12px;">${s.guardian_phone ? esc(s.guardian_phone) : '<span style="opacity:0.45;">Hidden</span>'}</td>
                    <td>
                      <select id="promo-${s.id}" name="promo_${s.id}" aria-label="Promotion decision for ${esc(s.name)}" class="select" style="height:32px;font-size:12px;width:auto;" data-promo="${s.id}" ${canDecide ? '' : 'disabled'}>
                        ${['Pending', 'Promote', 'Retain', 'Passed Out'].map((d) => `<option value="${d}" ${s.promotion_decision === d ? 'selected' : ''}>${d}</option>`).join('')}
                      </select>
                    </td>
                    <td><button type="button" class="btn btn--sm btn--outline-dark" data-remarks="${s.id}" data-rname="${esc(s.name)}" data-rcid="${s.class_id}">View / Add</button></td>
                    ${isHead() ? `<td><div class="row-wrap" style="flex-wrap:nowrap;">
                      <button type="button" class="btn btn--sm btn--outline-dark" data-s-edit="${s.id}" data-s-roll="${s.roll_no}" data-s-name="${esc(s.name)}" data-s-bsid="${esc(s.banglar_shiksha_id || '')}" data-s-phone="${esc(s.guardian_phone || '')}">Edit</button>
                      ${isActive
                        ? `<button type="button" class="btn btn--sm btn--oxblood" data-s-arch="${s.id}" data-s-name="${esc(s.name)}">Archive</button>`
                        : `<button type="button" class="btn btn--sm btn--chartreuse" data-s-rest="${s.id}" data-s-name="${esc(s.name)}">Restore</button>`}
                    </div></td>` : ''}
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
        ${isHead() ? (state.classes.length ? `
          <form id="stu-form" class="grid-4" style="border-top:1px solid var(--soil-stroke);padding-top:12px;">
            <div class="field"><label>Section *</label><select id="s-cls" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Roll No *</label><input id="s-roll" class="input" type="number" min="1" required /></div>
            <div class="field"><label>Student Name *</label><input id="s-name" class="input" required /></div>
            <div class="field"><label>Banglar Shiksha ID</label><input id="s-bsid" class="input mono" /></div>
            <div class="field"><label>Guardian Phone</label><input id="s-phone" class="input mono" /></div>
            <div class="field"><label>Password (default: learner1234)</label><input id="s-pw" class="input mono" minlength="6" maxlength="64" autocomplete="new-password" placeholder="learner1234" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Add Student', 'soil', 'type="submit"')}</div>
          </form>` : '<p style="border-top:1px solid var(--soil-stroke);padding-top:12px;font-size:12.5px;color:var(--soil-soft);">Create at least one Class &amp; Section above before adding students.</p>') : ''}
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
              <input id="rem-txt" class="input" required placeholder="Add student remark" />
              <button type="submit" class="btn btn--soil">Save Remark</button>
            </form>` : '<p style="font-size:12px;color:var(--soil-soft);">Read-only (only this section’s CT or Admin/HM/TIC on emergency override can add remarks).</p>'}
        </div>` : ''}`;

    const stuBulk = document.getElementById('stu-bulk-btn');
    if (stuBulk) stuBulk.onclick = () => {
      const ctIds = (state.user && state.user.ct_class_ids) || [];
      const defaultCid = !isHead() && ctIds.length === 1 ? ctIds[0] : '';
      const defaultCls = defaultCid ? state.classes.find((c) => Number(c.id) === Number(defaultCid)) : null;
      openBulkImportModal('students', async () => { await loadWorkspaceData(); renderStudents(main); },
        defaultCls ? { classId: defaultCls.id, classLabel: `${defaultCls.class_name}-${defaultCls.section}` } : {});
    };
    main.querySelectorAll('[data-sec-tpl]').forEach((b) => {
      b.onclick = () => withBusy(b, async () => {
        try {
          await downloadStudentsXlsxTemplate(b.dataset.secTpl, b.dataset.secLbl);
          toast(`Downloaded ${b.dataset.secLbl} Excel template.`, 'ok');
        } catch (ex) { toast(ex.message || 'Could not download template.', 'err'); }
      });
    });
    main.querySelectorAll('[data-sec-bulk]').forEach((b) => {
      b.onclick = () => openBulkImportModal('students', async () => { await loadWorkspaceData(); renderStudents(main); }, {
        classId: b.dataset.secBulk,
        classLabel: b.dataset.secLbl,
      });
    });
    const stuExportData = () => {
      // Q4=A: export ONLY columns visible to the logged-in user (backend already masks private creds for non-CT/non-Head!)
      const hasAnyPrivate = isHead() || filtered.some((s) => isCTOf(s.class_id));
      const headers = ['Roll', 'Name', 'Class-Section', 'Banglar Shiksha ID', 'Promotion', 'Status'];
      if (hasAnyPrivate) headers.push('Student ID', 'Password', 'Guardian Phone');
      const rows = filtered.map((s) => {
        const isActive = s.is_active !== 0 && s.is_active !== false;
        const canSee = isHead() || isCTOf(s.class_id);
        const r = [s.roll_no, s.name, `${s.class_name}-${s.section}`, s.banglar_shiksha_id || '', s.promotion_decision || 'Pending', isActive ? 'Active' : 'Archived'];
        if (hasAnyPrivate) r.push(canSee ? (s.student_uid || '') : '', canSee ? (s.student_password || '') : '', canSee ? (s.guardian_phone || '') : '');
        return r;
      });
      return { headers, rows };
    };
    const stuCsv = document.getElementById('stu-csv-btn');
    if (stuCsv) stuCsv.onclick = () => { const d = stuExportData(); exportCsv(`students_${state.currentSession}.csv`, d.headers, d.rows); };
    const stuPrt = document.getElementById('stu-print-btn');
    if (stuPrt) stuPrt.onclick = () => { const d = stuExportData(); printTable('Students Directory', d.headers, d.rows); };

    document.getElementById('stu-cls-filter').onchange = (e) => { state.selectedClassFilter = e.target.value; renderStudents(main); };
    const archTog = document.getElementById('stu-arch-toggle');
    if (archTog) archTog.onclick = async () => {
      state.showArchivedStudents = !state.showArchivedStudents;
      await loadWorkspaceData();
      renderStudents(main);
    };
    main.querySelectorAll('[data-s-edit]').forEach((b) => {
      b.onclick = () => openModal({
        title: `Edit Student: ${b.dataset.sName}`,
        fields: [
          { name: 'roll_no', label: 'Roll No *', type: 'number', value: b.dataset.sRoll, required: true },
          { name: 'name', label: 'Student Name *', value: b.dataset.sName, required: true },
          { name: 'banglar_shiksha_id', label: 'Banglar Shiksha ID', value: b.dataset.sBsid, mono: true },
          { name: 'guardian_phone', label: 'Guardian Phone', value: b.dataset.sPhone, mono: true },
        ],
        submitLabel: 'Save Student',
        onSubmit: async (vals) => {
          await api(`/api/students/${b.dataset.sEdit}`, { method: 'PATCH', body: JSON.stringify({ roll_no: Number(vals.roll_no), name: vals.name.trim(), banglar_shiksha_id: (vals.banglar_shiksha_id || '').trim(), guardian_phone: (vals.guardian_phone || '').trim() }) });
          await loadWorkspaceData(); toast('Student updated.', 'ok'); renderStudents(main);
        },
      });
    });
    main.querySelectorAll('[data-s-arch]').forEach((b) => {
      b.onclick = () => openConfirmModal(
        `Archive / TC ${b.dataset.sName}?`,
        'This disables the student portal login immediately and hides the student from active lists. Past attendance, marks, chats, and Student ID stay safely preserved.',
        'Archive / TC',
        async () => {
          await api(`/api/students/${b.dataset.sArch}`, { method: 'DELETE' });
          await loadWorkspaceData(); toast('Student archived safely.', 'ok'); renderStudents(main);
        },
      );
    });
    main.querySelectorAll('[data-s-rest]').forEach((b) => {
      b.onclick = () => withBusy(b, async () => {
        try {
          await api(`/api/students/${b.dataset.sRest}/restore`, { method: 'POST' });
          await loadWorkspaceData(); toast(`Restored ${b.dataset.sName}.`, 'ok'); renderStudents(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    });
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
        const btn = cf.querySelector('button[type="submit"]');
        const nextVal = nextSel.value === '__custom__' ? (nextCustom.value.trim() || 'Passed Out') : nextSel.value;
        await withBusy(btn, async () => {
          try {
            await api('/api/classes', { method: 'POST', body: JSON.stringify({ class_name: nameInp.value.trim(), section: secInp.value.trim().toUpperCase(), class_teacher_id: document.getElementById('c-ct').value || null, room_no: document.getElementById('c-room').value.trim(), next_class_label: nextVal }) });
            await loadWorkspaceData(); toast('Class and section saved.', 'ok'); renderStudents(main);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
    }
    const sf = document.getElementById('stu-form');
    if (sf) sf.onsubmit = async (e) => {
      e.preventDefault();
      const btn = sf.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        try {
          const sPwEl = document.getElementById('s-pw');
          const res = await api('/api/students', { method: 'POST', body: JSON.stringify({ class_id: +document.getElementById('s-cls').value, roll_no: +document.getElementById('s-roll').value, name: document.getElementById('s-name').value.trim(), banglar_shiksha_id: document.getElementById('s-bsid').value.trim(), guardian_phone: document.getElementById('s-phone').value.trim(), password: sPwEl ? sPwEl.value.trim() : '' }) });
          await loadWorkspaceData();
          toast(res.student_uid ? `Student saved (ID: ${res.student_uid}).` : 'Student saved.', 'ok');
          renderStudents(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    main.querySelectorAll('[data-promo]').forEach((sel) => {
      let prevVal = sel.value;
      sel.onfocus = () => { prevVal = sel.value; };
      sel.onchange = async () => {
        const nextVal = sel.value;
        sel.disabled = true;
        try {
          await api('/api/sessions/promotion-decision', { method: 'POST', body: JSON.stringify({ student_id: +sel.dataset.promo, decision: nextVal }) });
          const stObj = state.students.find((x) => Number(x.id) === Number(sel.dataset.promo));
          if (stObj) stObj.promotion_decision = nextVal;
          state.pendingPromotionCount = state.students.filter((x) => (x.is_active !== 0 && x.is_active !== false) && x.promotion_decision === 'Pending').length;
          prevVal = nextVal;
          toast(`Updated promotion → ${nextVal}`, 'ok');
        } catch (ex) {
          sel.value = prevVal;
          toast(ex.message, 'err');
        } finally {
          sel.disabled = false;
        }
      };
    });
    main.querySelectorAll('[data-stpw]').forEach((b) => {
      b.onclick = () => openModal({
        title: `Change Student Password (${b.dataset.stuid})`,
        description: `Only you (this section's Class Teacher) can change ${b.dataset.stname}'s password. Any old student device is signed out immediately.`,
        fields: [{ name: 'new_password', label: 'New Password (min 6 chars) *', type: 'password', required: true, minLength: 6 }],
        submitLabel: 'Update Student Password',
        onSubmit: async (vals) => {
          await api(`/api/students/${b.dataset.stpw}/password`, { method: 'PATCH', body: JSON.stringify({ new_password: vals.new_password }) });
          await loadWorkspaceData();
          toast(`Password updated for ${b.dataset.stuid}.`, 'ok');
          renderStudents(main);
        },
      });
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
      const btn = rf.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        try {
          const res = await api(`/api/students/${state.selectedRemarksStudent.id}/remarks`, { method: 'POST', body: JSON.stringify({ remark_text: document.getElementById('rem-txt').value.trim() }) });
          const lr = await api(`/api/students/${state.selectedRemarksStudent.id}/remarks`);
          state.remarksList = lr.remarks || [];
          toast(res.is_override ? 'Saved remark (logged as Emergency Override).' : 'Remark saved.', 'ok');
          renderStudents(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
  }

  // ==========================================================================
  // NEW VIEWS: CLASS DIARY, STUDENT CHATS, MDM PHOTOS & SI/DI INSPECTOR (Q33-Q37)
  // ==========================================================================
  function renderDiaryStaff(main) {
    const canPost = !isInspector();
    const list = state.diaryEntries.filter((e) => !state.diaryFilterClass || String(e.class_id) === String(state.diaryFilterClass));
    const classMap = new Map();
    state.classes.forEach((c) => classMap.set(String(c.id), `${c.class_name}-${c.section}`));
    state.diaryEntries.forEach((e) => {
      if (e.class_id != null && !classMap.has(String(e.class_id))) {
        classMap.set(String(e.class_id), `${e.class_name}-${e.section}`);
      }
    });
    const filterClasses = Array.from(classMap.entries()).map(([id, label]) => ({ id, label }));
    main.innerHTML = `
      <div class="stack-md">
        ${canPost ? `
          <div class="surface surface-paper stack-sm">
            <div class="row-between"><h1 style="font-size:21px;font-weight:600;color:var(--soil);">Post Daily Class Diary (CW / HW)</h1><span class="chip chip--chartreuse">Read-Only for Students</span></div>
            <form id="df-form" class="stack-sm">
              <div class="grid-4">
                <div class="field"><label>Class-Section *</label><select id="df-cls" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
                <div class="field"><label>Subject *</label><input id="df-sub" class="input" required placeholder="Mathematics" /></div>
                <div class="field"><label>Type *</label><select id="df-type" class="select">${['Classwork','Homework','Assignment','Project','General Diary','Activity'].map((t) => `<option value="${t}">${t}</option>`).join('')}</select></div>
                <div class="field"><label>Date</label><input id="df-date" class="input" type="date" value="${todayIstIso()}" /></div>
              </div>
              <div class="grid-4">
                <div class="field"><label>Book name</label><input id="df-book" class="input" placeholder="Ganit Prakash" /></div>
                <div class="field"><label>Page no.</label><input id="df-page" class="input" placeholder="42–45" /></div>
                <div class="field"><label>Topic</label><input id="df-topic" class="input" placeholder="Chapter or topic" /></div>
                <div class="field"><label>Subtopic</label><input id="df-subtopic" class="input" placeholder="Optional subtopic" /></div>
              </div>
              <div class="field"><label>Classwork / Homework details *</label><textarea id="df-body" class="input" rows="3" style="height:auto;padding:12px;" required placeholder="Write clear instructions for students"></textarea></div>
              <div class="row-between" style="flex-wrap:wrap;gap:10px;">
                <input id="df-file" class="input" type="file" accept=".pdf,image/png,image/jpeg,image/webp" style="max-width:300px;padding-top:8px;" aria-label="Optional attachment" />
                ${splitCta('Publish to Diary', 'soil', 'type="submit"')}
              </div>
            </form>
          </div>` : ''}
        <div class="surface surface-moss stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:10px;">
            <h2 style="font-size:20px;font-weight:600;color:var(--paper);">Recent Class Diary Entries (${list.length})</h2>
            <select id="df-filter-cls" class="select" aria-label="Filter diary by class" style="max-width:220px;height:36px;">
              <option value="">All Classes</option>
              ${filterClasses.map((c) => `<option value="${esc(c.id)}" ${String(state.diaryFilterClass) === String(c.id) ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
            </select>
          </div>
          ${list.length ? list.map((e) => `
            <div class="surface surface-paper stack-xs">
              <div class="row-between" style="flex-wrap:wrap;gap:8px;">
                <div class="row-wrap">
                  <span class="chip chip--soil">${esc(e.class_name)}-${esc(e.section)}</span>
                  <strong>${esc(e.subject)}</strong>
                  <span class="chip ${e.entry_type === 'Homework' ? 'chip--terracotta' : 'chip--chartreuse'}">${esc(e.entry_type)}</span>
                  <span class="mono" style="font-size:11.5px;color:var(--soil-soft);">${esc(e.entry_date)}</span>
                </div>
                ${canPost && (isHead() || e.author_user_id === state.user.id) ? `<button type="button" class="btn btn--sm btn--oxblood" data-ddel="${e.id}">Remove</button>` : ''}
              </div>
              ${e.topic ? `<div style="font-size:13px;"><strong>${esc(e.topic)}</strong>${e.subtopic ? ` — ${esc(e.subtopic)}` : ''}${e.book_name ? ` (${esc(e.book_name)}${e.page_no ? `, p.${esc(e.page_no)}` : ''})` : ''}</div>` : ''}
              <div style="font-size:13.5px;white-space:pre-wrap;">${esc(e.body_text)}</div>
              <div class="row-between" style="font-size:11.5px;color:var(--soil-soft);">
                <span>${esc(e.author_name)} (${esc(e.author_post)}) · ${esc((e.created_at_ist || '').slice(11, 16))} IST</span>
                ${e.attachment_name ? `<button type="button" class="btn btn--sm btn--outline-dark" data-datt="${esc(e.attachment_name)}">${ICO_CLIP} Open attachment</button>` : ''}
              </div>
            </div>`).join('') : '<p style="color:var(--bone-soft);">No diary entries posted yet.</p>'}
        </div>
      </div>`;
    const fc = document.getElementById('df-filter-cls');
    if (fc) fc.onchange = (ev) => { state.diaryFilterClass = ev.target.value; renderDiaryStaff(main); };
    const ff = document.getElementById('df-form');
    if (ff) ff.onsubmit = async (e) => {
      e.preventDefault();
      const btn = ff.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        const fd = new FormData();
        fd.append('class_id', document.getElementById('df-cls').value);
        fd.append('subject', document.getElementById('df-sub').value.trim());
        fd.append('entry_type', document.getElementById('df-type').value);
        fd.append('entry_date', document.getElementById('df-date').value);
        fd.append('book_name', document.getElementById('df-book').value.trim());
        fd.append('page_no', document.getElementById('df-page').value.trim());
        fd.append('topic', document.getElementById('df-topic').value.trim());
        fd.append('subtopic', document.getElementById('df-subtopic').value.trim());
        fd.append('body_text', document.getElementById('df-body').value.trim());
        const f = document.getElementById('df-file').files[0];
        if (f) fd.append('attachment', f);
        try {
          await api('/api/diary', { method: 'POST', body: fd });
          toast('Diary entry published.', 'ok');
          await loadWorkspaceData(); renderDiaryStaff(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    main.querySelectorAll('[data-ddel]').forEach((b) => {
      b.onclick = () => openConfirmModal('Remove Diary Entry?', 'This hides the diary entry from students.', 'Remove', async () => {
        await api(`/api/diary/${b.dataset.ddel}`, { method: 'DELETE' });
        await loadWorkspaceData(); renderDiaryStaff(main);
      });
    });
    main.querySelectorAll('[data-datt]').forEach((b) => {
      b.onclick = async () => {
        try { await downloadAuthBlob(`/api/diary/attachment/${encodeURIComponent(b.dataset.datt)}`, b.dataset.datt); }
        catch (ex) { toast(ex.message, 'err'); }
      };
    });
  }

  // ==========================================================================
  // LECTURES (Unlisted / Public YouTube Embeds w/ Thumbnails — Zero Drive Upload!)
  // ==========================================================================
  const LECTURE_PLAY_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

  function lectureStatusLabel(st) {
    if (st === 'live') return 'Live Now';
    if (st === 'upcoming') return 'Upcoming';
    return 'Recorded';
  }

  function canManageLecture(lec) {
    return isHead() || (state.user && Number(lec.author_user_id) === Number(state.user.id));
  }

  function renderLecturesStaff(main) {
    const classOpts = (selectedVal, includeWholeSchool) => `
      ${includeWholeSchool ? `<option value="__all__" ${selectedVal === '__all__' ? 'selected' : ''}>Whole School (All Classes)</option>` : ''}
      ${state.classes.map((c) => `<option value="${c.id}" ${String(selectedVal) === String(c.id) ? 'selected' : ''}>${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}`;

    const buildGrid = () => {
      const qLow = state.lectureQuery.toLowerCase();
      const filtered = state.lectures.filter((l) => {
        if (state.lectureFilterClass === 'all' && l.scope !== 'all') return false;
        if (state.lectureFilterClass && state.lectureFilterClass !== 'all' && (l.scope !== 'class' || String(l.class_id) !== String(state.lectureFilterClass))) return false;
        if (state.lectureFilterStatus !== 'all' && l.status !== state.lectureFilterStatus) return false;
        if (qLow && !`${l.title} ${l.description} ${l.subject} ${l.author_name} ${l.class_label}`.toLowerCase().includes(qLow)) return false;
        return true;
      });
      if (!filtered.length) {
        return '<p style="font-size:13px;color:var(--bone-soft);">No lectures added yet. Paste an unlisted or public YouTube link above to get started.</p>';
      }
      return `<div class="lecture-grid">${filtered.map((l) => {
        const st = l.status || 'recorded';
        const dt = String(l.created_at_ist || '').slice(0, 10);
        const editable = canManageLecture(l);
        return `
          <article class="lecture-card">
            <button type="button" class="lecture-thumb-btn" data-lec-watch="${l.id}" aria-label="Preview ${esc(l.title)}">
              <img class="lecture-thumb" src="${esc(l.thumbnail_url)}" alt="${esc(l.title)}" loading="lazy" data-lec-thumb />
              <div class="lecture-thumb-fallback" style="display:none;">Video Lecture</div>
              <span class="lecture-status-pill lecture-status-pill--${esc(st)}">${esc(lectureStatusLabel(st))}</span>
              <span class="lecture-play-badge">${LECTURE_PLAY_SVG}</span>
            </button>
            <div class="lecture-card-body">
              <h3 class="lecture-card-title">${esc(l.title)}</h3>
              ${l.description ? `<p class="lecture-card-desc">${esc(l.description)}</p>` : ''}
              <div class="lecture-card-meta">
                <span class="chip chip--lilac">${esc(l.class_label)}</span>
                ${l.subject ? `<span class="chip chip--sand">${esc(l.subject)}</span>` : ''}
                <span>${esc(l.author_name)}</span>
                ${dt ? `<span class="mono">${esc(dt)}</span>` : ''}
              </div>
              <div class="lecture-card-actions">
                <button type="button" class="btn btn--sm btn--soil" data-lec-watch="${l.id}">Watch</button>
                ${editable ? `
                  <button type="button" class="btn btn--sm btn--outline-dark" data-lec-edit="${l.id}">Edit</button>
                  <button type="button" class="btn btn--sm btn--oxblood" data-lec-del="${l.id}">Delete</button>
                ` : ''}
              </div>
            </div>
          </article>`;
      }).join('')}</div>`;
    };

    const active = state.activeLecturePreview && state.lectures.find((x) => Number(x.id) === Number(state.activeLecturePreview.id));

    main.innerHTML = `
      <div class="stack-md">
        <div id="staff-lecture-player-slot">${active ? `
          <div class="lecture-player-card">
            <div class="row-between" style="flex-wrap:wrap;gap:8px;">
              <div>
                <div class="row-wrap" style="gap:8px;">
                  <span class="lecture-status-pill lecture-status-pill--${esc(active.status || 'recorded')}" style="position:static;">${esc(lectureStatusLabel(active.status || 'recorded'))}</span>
                  <span class="chip chip--lilac">${esc(active.class_label)}</span>
                  ${active.subject ? `<span class="chip chip--sand">${esc(active.subject)}</span>` : ''}
                </div>
                <h2 style="font-size:19px;font-weight:600;color:var(--paper);margin:8px 0 0;">${esc(active.title)}</h2>
              </div>
              <button type="button" class="btn btn--sm btn--outline" id="lec-preview-close">Close</button>
            </div>
            <div id="staff-wbyt-mount"></div>
            ${active.description ? `<p style="font-size:13.5px;line-height:1.55;color:var(--bone-soft);margin:0;white-space:pre-line;">${esc(active.description)}</p>` : ''}
            <div style="font-size:12px;color:var(--bone-soft);border-top:1px solid var(--hairline);padding-top:8px;">Posted by <strong>${esc(active.author_name)}</strong> (${esc(active.author_post)}) · <span class="mono">${esc(String(active.created_at_ist || '').slice(0, 16))}</span></div>
          </div>` : ''}
        </div>

        <div class="surface surface-paper stack-sm">
          <div>
            <h1 style="font-size:22px;font-weight:600;color:var(--soil);">Post YouTube Lecture</h1>
            <p style="font-size:12.5px;color:var(--soil-soft);">Paste any <strong>Unlisted</strong> or <strong>Public</strong> YouTube link (from any channel). Videos play directly inside the Student Portal with thumbnail &amp; description — <strong>zero Drive storage used</strong>.</p>
          </div>
          ${(state.classes.length || isHead()) ? `
            <form id="lec-form" class="stack-sm">
              <div class="grid-3">
                <div class="field"><label for="lec-cls">Class &amp; Section *</label><select id="lec-cls" class="select" required>${classOpts(state.classes.length ? state.classes[0].id : (isHead() ? '__all__' : ''), isHead())}</select></div>
                <div class="field"><label for="lec-sub">Subject</label><input id="lec-sub" class="input" maxlength="80" placeholder="Mathematics, Physics…" /></div>
                <div class="field"><label for="lec-status">Status</label><select id="lec-status" class="select"><option value="recorded">Recorded</option><option value="live">Live Now</option><option value="upcoming">Upcoming</option></select></div>
              </div>
              <div class="grid-2">
                <div class="field"><label for="lec-title">Lecture Title *</label><input id="lec-title" class="input" maxlength="160" required placeholder="Chapter 4: Quadratic Equations" /></div>
                <div class="field"><label for="lec-url">YouTube Video Link *</label><input id="lec-url" class="input mono" required placeholder="https://youtu.be/... or https://www.youtube.com/watch?v=..." /></div>
              </div>
              <div class="field"><label for="lec-desc">Description</label><textarea id="lec-desc" class="input" rows="2" maxlength="2000" placeholder="Topics covered, homework notes, or timestamps"></textarea></div>
              <div class="row-wrap" style="justify-content:flex-end;">
                ${splitCta('Publish Lecture', 'soil', 'type="submit"')}
              </div>
            </form>` : '<p style="font-size:13px;color:var(--soil-soft);">Create at least one Class &amp; Section under Classes &amp; Students before posting lectures.</p>'}
        </div>

        <div class="surface surface-moss stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <h2 style="font-size:20px;font-weight:600;color:var(--paper);">Published Lectures (${state.lectures.length})</h2>
            <button type="button" id="lec-refresh" class="btn btn--sm btn--chartreuse">Refresh</button>
          </div>
          <div class="row-wrap">
            <select id="lec-filter-cls" class="select" style="max-width:200px;">
              <option value="">All Classes &amp; Sections</option>
              <option value="all" ${state.lectureFilterClass === 'all' ? 'selected' : ''}>Whole School</option>
              ${state.classes.map((c) => `<option value="${c.id}" ${String(state.lectureFilterClass) === String(c.id) ? 'selected' : ''}>${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}
            </select>
            <select id="lec-filter-status" class="select" style="max-width:160px;">
              <option value="all" ${state.lectureFilterStatus === 'all' ? 'selected' : ''}>All Status</option>
              <option value="live" ${state.lectureFilterStatus === 'live' ? 'selected' : ''}>Live Now</option>
              <option value="upcoming" ${state.lectureFilterStatus === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="recorded" ${state.lectureFilterStatus === 'recorded' ? 'selected' : ''}>Recorded</option>
            </select>
            <input id="lec-search" class="input" style="max-width:240px;" value="${esc(state.lectureQuery)}" placeholder="Search title, subject…" />
          </div>
          <div id="lec-grid">${buildGrid()}</div>
        </div>
      </div>`;

    const bindCardActions = () => {
      main.querySelectorAll('[data-lec-thumb]').forEach((img) => {
        img.addEventListener('error', () => {
          img.style.display = 'none';
          if (img.nextElementSibling) img.nextElementSibling.style.display = 'flex';
        });
      });
      main.querySelectorAll('[data-lec-watch]').forEach((el) => {
        el.onclick = () => {
          const lec = state.lectures.find((x) => Number(x.id) === Number(el.dataset.lecWatch));
          if (!lec) return;
          state.activeLecturePreview = lec;
          renderLecturesStaff(main);
          const slot = document.getElementById('staff-lecture-player-slot');
          if (slot) slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
      });
      main.querySelectorAll('[data-lec-edit]').forEach((el) => {
        el.onclick = () => {
          const lec = state.lectures.find((x) => Number(x.id) === Number(el.dataset.lecEdit));
          if (!lec) return;
          const curTarget = lec.scope === 'all' ? '__all__' : String(lec.class_id);
          const selOpts = [];
          if (isHead()) selOpts.push({ value: '__all__', label: 'Whole School (All Classes)' });
          state.classes.forEach((c) => selOpts.push({ value: String(c.id), label: `${c.class_name}-${c.section}` }));
          openModal({
            title: `Edit Lecture: ${lec.title}`,
            fields: [
              { name: 'target', label: 'Class & Section *', type: 'select', value: curTarget, options: selOpts, required: true },
              { name: 'subject', label: 'Subject', value: lec.subject || '' },
              { name: 'status', label: 'Status', type: 'select', value: lec.status || 'recorded', options: [{ value: 'recorded', label: 'Recorded' }, { value: 'live', label: 'Live Now' }, { value: 'upcoming', label: 'Upcoming' }] },
              { name: 'title', label: 'Lecture Title *', value: lec.title, required: true },
              { name: 'youtube_url', label: 'New YouTube Link (leave blank to keep current)', value: '', mono: true },
              { name: 'description', label: 'Description', value: lec.description || '' },
            ],
            submitLabel: 'Save Changes',
            onSubmit: async (vals) => {
              const isAll = vals.target === '__all__';
              const payload = {
                scope: isAll ? 'all' : 'class',
                class_id: isAll ? null : Number(vals.target),
                subject: (vals.subject || '').trim(),
                status: vals.status || 'recorded',
                title: (vals.title || '').trim(),
                description: (vals.description || '').trim(),
              };
              if ((vals.youtube_url || '').trim()) payload.youtube_url = vals.youtube_url.trim();
              const res = await api(`/api/lectures/${lec.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
              if (state.activeLecturePreview && Number(state.activeLecturePreview.id) === Number(lec.id)) {
                state.activeLecturePreview = res.lecture;
              }
              await loadWorkspaceData();
              toast('Lecture updated.', 'ok');
              renderLecturesStaff(main);
            },
          });
        };
      });
      main.querySelectorAll('[data-lec-del]').forEach((el) => {
        el.onclick = () => {
          const lec = state.lectures.find((x) => Number(x.id) === Number(el.dataset.lecDel));
          if (!lec) return;
          openConfirmModal(
            `Delete "${lec.title}"?`,
            'This hides the lecture from students right away. The original YouTube video is not affected.',
            'Delete Lecture',
            async () => {
              await api(`/api/lectures/${lec.id}`, { method: 'DELETE' });
              if (state.activeLecturePreview && Number(state.activeLecturePreview.id) === Number(lec.id)) {
                state.activeLecturePreview = null;
    if (window.WBYTPlayer) window.WBYTPlayer.destroy();
              }
              await loadWorkspaceData();
              toast('Lecture removed.', 'ok');
              renderLecturesStaff(main);
            },
          );
        };
      });
    };
    bindCardActions();

    const closeBtn = document.getElementById('lec-preview-close');
    if (closeBtn) closeBtn.onclick = () => { if (window.WBYTPlayer) window.WBYTPlayer.destroy(); state.activeLecturePreview = null; renderLecturesStaff(main); };
    const mountEl = document.getElementById('staff-wbyt-mount');
    if (active && mountEl && window.WBYTPlayer) {
      window.WBYTPlayer.mount(mountEl, { videoId: active.youtube_id, title: active.title });
    }
    document.getElementById('lec-refresh').onclick = async () => {
      try { state.lectures = (await api('/api/lectures')).lectures || []; } catch (ex) { toast(ex.message, 'err'); }
      renderLecturesStaff(main);
    };
    document.getElementById('lec-filter-cls').onchange = (e) => {
      state.lectureFilterClass = e.target.value;
      document.getElementById('lec-grid').innerHTML = buildGrid();
      bindCardActions();
    };
    document.getElementById('lec-filter-status').onchange = (e) => {
      state.lectureFilterStatus = e.target.value;
      document.getElementById('lec-grid').innerHTML = buildGrid();
      bindCardActions();
    };
    document.getElementById('lec-search').oninput = (e) => {
      state.lectureQuery = e.target.value;
      document.getElementById('lec-grid').innerHTML = buildGrid();
      bindCardActions();
    };

    const form = document.getElementById('lec-form');
    if (form) form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      const rawTarget = document.getElementById('lec-cls').value;
      const isAll = rawTarget === '__all__';
      await withBusy(btn, async () => {
        try {
          await api('/api/lectures', {
            method: 'POST',
            body: JSON.stringify({
              scope: isAll ? 'all' : 'class',
              class_id: isAll ? null : Number(rawTarget),
              subject: document.getElementById('lec-sub').value.trim(),
              status: document.getElementById('lec-status').value,
              title: document.getElementById('lec-title').value.trim(),
              youtube_url: document.getElementById('lec-url').value.trim(),
              description: document.getElementById('lec-desc').value.trim(),
            }),
          });
          await loadWorkspaceData();
          toast('Lecture published.', 'ok');
          renderLecturesStaff(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
  }

  function renderChatsStaff(main) {
    const sel = state.activeChatPair;
    main.innerHTML = `
      <div class="surface surface-moss stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:8px;">
          <div>
            <h1 style="font-size:22px;font-weight:600;color:var(--paper);">1-to-1 Student ↔ Teacher Chats</h1>
            <p style="font-size:12.5px;color:var(--bone-soft);">${isHead() && !state.user.teacher_id ? 'Read-only child-safety oversight (every view is recorded in Audit Log).' : 'Private 1-to-1 text conversations with your own class students.'}</p>
          </div>
          <button type="button" id="ch-refresh" class="btn btn--sm btn--chartreuse">Refresh Threads</button>
        </div>
        <div class="grid-2" style="align-items:start;">
          <div class="stack-xs">
            ${state.chatThreads.length ? state.chatThreads.map((t) => `
              <button type="button" class="btn btn--outline" style="justify-content:space-between;text-align:left;height:auto;padding:10px 12px;${sel && sel.student_id === t.student_id && sel.teacher_id === t.teacher_id ? 'background:var(--chartreuse);color:var(--soil);' : ''}" data-open-ch="${t.student_id}|${t.teacher_id}" data-ch-lbl="${esc(t.student_name)} (${esc(t.class_name)}-${esc(t.section)}) ↔ ${esc(t.teacher_name)}">
                <span><strong>${esc(t.student_name)}</strong> (${esc(t.class_name)}-${esc(t.section)})<br><span style="font-size:11px;opacity:0.8;">↔ ${esc(t.teacher_name)} (${esc(t.teacher_code)}) · ${t.message_count} msgs</span></span>
              </button>`).join('') : '<p style="color:var(--bone-soft);font-size:13px;">No student messages yet.</p>'}
          </div>
          <div class="surface surface-paper stack-sm">
            ${sel ? `
              <strong>${esc(sel.label)}</strong>
              <div class="stack-xs" style="max-height:360px;overflow-y:auto;">
                ${state.activeChatMessages.map((m) => `
                  <div class="trace-item" style="${m.sender_role === 'teacher' ? 'background:var(--chartreuse);' : 'background:var(--sand);'}">
                    <strong>${esc(m.sender_name)}</strong> <span class="mono" style="font-size:10.5px;opacity:0.7;">${esc(m.created_at_ist)} IST</span>
                    <div style="white-space:pre-wrap;margin-top:3px;">${esc(m.message_text)}</div>
                  </div>`).join('')}
              </div>
              ${state.activeChatCanReply ? `
                <form id="tch-reply-f" class="row-wrap" style="flex-wrap:nowrap;">
                  <input id="tch-reply-inp" class="input" required maxlength="1500" placeholder="Write a reply" />
                  <button type="submit" class="btn btn--soil">Send</button>
                </form>` : '<div class="chip chip--lilac">Read-Only Safety Oversight</div>'}
            ` : '<p style="color:var(--soil-soft);font-size:13px;">Select a conversation thread on the left.</p>'}
          </div>
        </div>
      </div>`;
    document.getElementById('ch-refresh').onclick = async () => { await loadWorkspaceData(); renderChatsStaff(main); };
    main.querySelectorAll('[data-open-ch]').forEach((b) => {
      b.onclick = async () => {
        const [sid, tid] = b.dataset.openCh.split('|').map(Number);
        try {
          const res = await api(`/api/teacher/chats/${sid}/${tid}`);
          state.activeChatPair = { student_id: sid, teacher_id: tid, label: b.dataset.chLbl };
          state.activeChatMessages = res.messages || [];
          state.activeChatCanReply = !!res.can_reply;
          renderChatsStaff(main);
        } catch (ex) { toast(ex.message, 'err'); }
      };
    });
    const rf = document.getElementById('tch-reply-f');
    if (rf) rf.onsubmit = async (e) => {
      e.preventDefault();
      const btn = rf.querySelector('button[type="submit"]');
      await withBusy(btn, async () => {
        try {
          await api(`/api/teacher/chats/${sel.student_id}`, { method: 'POST', body: JSON.stringify({ message_text: document.getElementById('tch-reply-inp').value.trim() }) });
          const res = await api(`/api/teacher/chats/${sel.student_id}/${sel.teacher_id}`);
          state.activeChatMessages = res.messages || [];
          renderChatsStaff(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
  }

  function renderMdmPhotosStaff(main) {
    const todayIst = todayIstIso();
    main.innerHTML = `
      <div class="stack-md">
        ${canUploadMdmPhoto() ? `
          <div class="surface surface-paper stack-sm">
            <div class="row-between" style="flex-wrap:wrap;gap:8px;"><h1 style="font-size:21px;font-weight:600;color:var(--soil);">Upload Mid-Day Meal (MDM) Photo</h1><span class="chip chip--chartreuse">Optional · 7-Day Auto-Clean</span></div>
            <p style="font-size:12.5px;color:var(--soil-soft);">Photos are shrunk to WebP (~60–120 KB, max 1280px). Only today and the last 7 days are kept; older images are removed automatically.</p>
            <form id="mdm-up-f" class="grid-4">
              <div class="field"><label>Date (last 7 days)</label><input id="mp-date" class="input" type="date" value="${todayIst}" min="${todayIstIso(-6)}" max="${todayIst}" /></div>
              <div class="field"><label>Caption / Menu</label><input id="mp-cap" class="input" placeholder="Rice, Dal, Egg Curry" /></div>
              <div class="field"><label>Photo *</label><input id="mp-file" class="input" type="file" accept="image/png,image/jpeg,image/webp" required style="padding-top:9px;" /></div>
              <div class="field" style="justify-content:flex-end;">${splitCta('Compress & Upload', 'soil', 'id="mp-btn" type="submit"')}</div>
            </form>
          </div>` : ''}
        <div class="surface surface-moss stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <h2 style="font-size:20px;font-weight:600;color:var(--paper);">Shared MDM Photos — Last 7 Days (${state.mdmPhotos.length})</h2>
            <span class="chip chip--lilac">Older than 7 days auto-deleted</span>
          </div>
          ${state.mdmPhotos.length ? `<div class="grid-3">
            ${state.mdmPhotos.map((p) => `
              <div class="surface surface-paper stack-xs" style="padding:10px;">
                <img alt="${esc(p.caption || 'MDM Photo')}" data-staff-mdm="${esc(p.filename)}" style="width:100%;height:165px;object-fit:cover;border-radius:10px;background:var(--sand);" />
                <div class="row-between"><strong>${esc(p.date)}</strong><span class="chip ${p.date === todayIst ? 'chip--chartreuse' : 'chip--sand'}" style="height:20px;font-size:10px;padding:0 8px;">${p.date === todayIst ? 'Today' : 'This Week'}</span></div>
                <div style="font-size:12.5px;">${esc(p.caption || 'Mid-Day Meal')}</div>
                <div class="mono" style="font-size:11px;color:var(--soil-soft);">${esc(p.uploaded_by_name)} · ${esc(p.size_kb)} KB</div>
              </div>`).join('')}
          </div>` : '<p style="color:var(--bone-soft);">No MDM photos uploaded in the last 7 days.</p>'}
        </div>
      </div>`;
    const uf = document.getElementById('mdm-up-f');
    if (uf) uf.onsubmit = async (e) => {
      e.preventDefault();
      const rawFile = document.getElementById('mp-file').files[0];
      if (!rawFile) return;
      const btn = document.getElementById('mp-btn');
      await withBusy(btn, async () => {
        try {
          const compressed = await compressImageToWebp(rawFile);
          const fd = new FormData();
          fd.append('date', document.getElementById('mp-date').value);
          fd.append('caption', document.getElementById('mp-cap').value.trim());
          fd.append('photo', compressed);
          const res = await api('/api/mdm/photos', { method: 'POST', body: fd });
          toast(`Uploaded WebP (${res.size_kb} KB, down from ${(rawFile.size / 1024).toFixed(0)} KB).`, 'ok');
          await loadWorkspaceData(); renderMdmPhotosStaff(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    main.querySelectorAll('[data-staff-mdm]').forEach(async (img) => {
      try { img.src = await fetchAuthBlobUrl(`/api/mdm/photos/file/${encodeURIComponent(img.dataset.staffMdm)}`); }
      catch (_) {}
    });
  }

  function renderInspectorOverview(main) {
    const d = state.inspectorData || { counts: {}, mdm_logs: [], mdm_photos: [], diary: [], notices: [] };
    const c = d.counts || {};
    main.innerHTML = `
      <div class="stack-md">
        <div class="surface surface-paper">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <div>
              <h1 style="font-size:23px;font-weight:600;color:var(--soil);">${esc(state.user.post_name)} Read-Only Oversight</h1>
              <p style="font-size:13px;color:var(--soil-soft);">Viewing <strong>${esc((state.school && state.school.name) || '')}</strong> (${esc(state.schoolCode)}). Zero edit access. Guardian phones, student credentials &amp; private chats are strictly hidden.</p>
            </div>
            <span class="chip chip--lilac">Read-Only Inspector</span>
          </div>
        </div>
        <div class="grid-4">
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Teachers</div><div style="font-size:28px;font-weight:600;color:var(--paper);">${c.teachers || 0}</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Students</div><div style="font-size:28px;font-weight:600;color:var(--paper);">${c.students || 0}</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Sections</div><div style="font-size:28px;font-weight:600;color:var(--paper);">${c.classes || 0}</div></div>
          <div class="surface surface-moss"><div style="font-size:12px;color:var(--bone-soft);">Avg Attendance</div><div style="font-size:28px;font-weight:600;color:var(--chartreuse);">${c.attendance_pct || 0}%</div></div>
        </div>
        <div class="surface surface-moss stack-sm">
          <h2 style="font-size:19px;font-weight:600;color:var(--paper);">Recent Mid-Day Meal (MDM) Logs</h2>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Primary</th><th>Upper Primary</th><th>Rice (kg)</th><th>Menu</th></tr></thead><tbody>
            ${(d.mdm_logs || []).length ? d.mdm_logs.map((m) => `<tr><td class="mono">${esc(m.date)}</td><td>${m.students_fed_primary}</td><td>${m.students_fed_upper_primary}</td><td>${m.rice_kg_used}</td><td>${esc(m.menu)}</td></tr>`).join('') : '<tr><td colspan="5">No MDM logs yet.</td></tr>'}
          </tbody></table></div>
        </div>
      </div>`;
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
        <div id="ops-out" class="surface surface-sand" style="display:none;padding:16px;overflow-x:auto;"></div>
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
      const arr = d && (d.merit_list || d.students || d.chronic_absentees || d.rows || (Array.isArray(d.records) ? d.records : null));
      let exportBar = '';
      if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === 'object') {
        exportBar = '<div class="row-wrap" style="justify-content:flex-end;margin-bottom:10px;"><button type="button" class="btn btn--sm btn--outline-dark" id="ops-out-csv">Export CSV</button><button type="button" class="btn btn--sm btn--outline-dark" id="ops-out-print">Print</button></div>';
      }
      out.innerHTML = exportBar + renderReadableResult(d);
      if (exportBar) {
        const keys = Object.keys(arr[0]);
        const exRows = arr.map((item) => keys.map((k) => item[k]));
        const lbl = (d.exam_name ? `merit_${d.exam_name}` : (d.period ? `attendance_${d.class || 'report'}` : 'report')).replace(/[^A-Za-z0-9_\-]+/g, '_');
        document.getElementById('ops-out-csv').onclick = () => exportCsv(`${lbl}.csv`, keys, exRows);
        document.getElementById('ops-out-print').onclick = () => printTable((d.exam_name ? `Merit List — ${d.exam_name}` : (d.class ? `Report — ${d.class}` : 'School Report')), keys, exRows);
      }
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
                    const archived = cell && Number(cell.teacher_active) === 0;
                    return `<td><button type="button" class="btn btn--sm ${archived ? 'btn--oxblood' : 'btn--outline'}" style="width:100%;font-size:10.5px;" data-cell="${d}|${p}" ${isHead() ? '' : 'disabled'}>${cell ? `${esc(cell.subject)} (${esc(cell.short_code)}${archived ? ' · Archived' : ''})` : '+ Set'}</button></td>`;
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
          const btn = e.currentTarget.querySelector('button[type="submit"]');
          await withBusy(btn, async () => {
            try {
              const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_routine_pdf', args: { filter_type: rtType.value, filter_value: rtVal.value } }) });
              showOut(res); await loadWorkspaceData();
            } catch (ex) { toast(ex.message, 'err'); }
          });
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
              await loadRoutineGrid(state.routineClassId); toast('Routine slot saved.', 'ok'); renderOperations(main);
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
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'mark_teacher_absent_and_find_proxies', args: { teacher_name: document.getElementById('px-t').value, date: document.getElementById('px-d').value, leave_status: document.getElementById('px-l').value } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
    } else if (state.opsTab === 'attendance') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes &amp; students first under Classes &amp; Students.</p>'; return; }
      const todayIso = todayIstIso();
      const monthAgoIso = todayIstIso(-30);
      body.innerHTML = `
        <div class="stack-md">
          <div class="stack-sm">
            <div class="row-wrap" style="align-items:flex-end;">
              <div class="field" style="min-width:190px;"><label>Section</label><select id="at-cid" class="select">${state.classes.map((c) => `<option value="${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
              <div class="field" style="min-width:165px;"><label>Date</label><input id="at-d" class="input" type="date" value="${todayIso}" /></div>
              <button type="button" id="at-load-grid" class="btn btn--sm btn--chartreuse" style="height:40px;">Load Checklist</button>
              <button type="button" id="at-all-p" class="btn btn--sm btn--outline" style="height:40px;">Mark All Present</button>
            </div>
            <div id="at-grid-meta" class="row-wrap"></div>
            <div id="at-grid-wrap" class="att-grid-list"></div>
            <div class="row-wrap" style="justify-content:space-between;align-items:center;">
              <div id="at-save-slot">${splitCta('Save Attendance', 'chartreuse', 'type="button" id="at-grid-save"')}</div>
              <span style="font-size:12px;color:var(--bone-soft);">Or use quick roll numbers below</span>
            </div>
          </div>
          <form id="att-f" class="grid-4" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Absent rolls</label><input id="at-r" class="input" placeholder="2, 5" /></div>
            <div class="field"><label>Late rolls (optional)</label><input id="at-lr" class="input" placeholder="7" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Save by Roll Numbers', 'paper', 'type="submit"')}</div>
          </form>
          <form id="att-rep-f" class="grid-4" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Report Section (CT / Head)</label><select id="ar-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
            <div class="field"><label>Start Date</label><input id="ar-s" class="input" type="date" value="${monthAgoIso}" /></div>
            <div class="field"><label>End Date</label><input id="ar-e" class="input" type="date" value="${todayIso}" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Attendance Report (<75%)', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;

      let attSheet = [];
      let attCanEdit = false;
      let attMarked = 0;
      let attReqSeq = 0;
      let attLoadedCid = null;
      let attLoadedDate = '';
      const syncRollInputs = () => {
        const ab = attSheet.filter((s) => s.status === 'A').map((s) => s.roll_no);
        const lt = attSheet.filter((s) => s.status === 'L').map((s) => s.roll_no);
        document.getElementById('at-r').value = ab.join(', ');
        document.getElementById('at-lr').value = lt.join(', ');
      };
      const renderSheet = () => {
        const meta = document.getElementById('at-grid-meta');
        const wrap = document.getElementById('at-grid-wrap');
        const saveBtn = document.getElementById('at-grid-save');
        const allPBtn = document.getElementById('at-all-p');
        const rollSubmit = document.querySelector('#att-f button[type="submit"]');
        const pCnt = attSheet.filter((s) => s.status === 'P').length;
        const aCnt = attSheet.filter((s) => s.status === 'A').length;
        const lCnt = attSheet.filter((s) => s.status === 'L').length;
        const isCurrentLoaded = attLoadedCid !== null && attLoadedCid === +document.getElementById('at-cid').value && attLoadedDate === document.getElementById('at-d').value;
        meta.innerHTML = `
          <span class="chip chip--chartreuse">Present: ${pCnt}</span>
          <span class="chip chip--oxblood">Absent: ${aCnt}</span>
          <span class="chip chip--terracotta">Late: ${lCnt}</span>
          ${attMarked > 0 ? `<span class="chip chip--lilac">Already marked (${attMarked}) — editing</span>` : '<span class="chip chip--sand">Not saved yet (defaults to P)</span>'}
          ${!attCanEdit ? '<span class="chip chip--oxblood">Read-only (CT / Head only)</span>' : ''}`;
        if (saveBtn) saveBtn.disabled = !attCanEdit || !attSheet.length || !isCurrentLoaded;
        if (allPBtn) allPBtn.disabled = !attCanEdit || !attSheet.length || !isCurrentLoaded;
        if (rollSubmit) rollSubmit.disabled = !attCanEdit || !isCurrentLoaded;
        if (!attSheet.length) {
          wrap.innerHTML = '<p style="font-size:13px;color:var(--bone-soft);">No active students in this section.</p>';
          return;
        }
        wrap.innerHTML = attSheet.map((s) => `
          <div class="att-row">
            <div class="att-row-info">
              <span class="att-roll mono">${s.roll_no}</span>
              <span class="att-name">${esc(s.name)}</span>
            </div>
            <div class="att-pal-group" role="group" aria-label="Roll ${s.roll_no} ${esc(s.name)} attendance">
              <button type="button" class="att-pal-btn ${s.status === 'P' ? 'is-p' : ''}" data-pal="${s.id}|P" ${attCanEdit ? '' : 'disabled'}>P</button>
              <button type="button" class="att-pal-btn ${s.status === 'A' ? 'is-a' : ''}" data-pal="${s.id}|A" ${attCanEdit ? '' : 'disabled'}>A</button>
              <button type="button" class="att-pal-btn ${s.status === 'L' ? 'is-l' : ''}" data-pal="${s.id}|L" ${attCanEdit ? '' : 'disabled'}>L</button>
            </div>
          </div>`).join('');
        wrap.querySelectorAll('[data-pal]').forEach((b) => {
          b.onclick = () => {
            const [sid, st] = b.dataset.pal.split('|');
            const obj = attSheet.find((x) => String(x.id) === sid);
            if (!obj) return;
            obj.status = st;
            syncRollInputs();
            renderSheet();
          };
        });
      };
      const loadSheet = async () => {
        const cid = +document.getElementById('at-cid').value;
        const dt = document.getElementById('at-d').value;
        if (!cid || !dt) return;
        const seq = ++attReqSeq;
        attLoadedCid = null;
        attLoadedDate = '';
        attSheet = [];
        attCanEdit = false;
        renderSheet();
        try {
          const res = await api(`/api/attendance/sheet?class_id=${cid}&date=${encodeURIComponent(dt)}`);
          if (seq !== attReqSeq) return; // Discard stale out-of-order response!
          attCanEdit = !!res.can_edit;
          attMarked = Number(res.marked_count || 0);
          attLoadedCid = cid;
          attLoadedDate = dt;
          attSheet = (res.students || []).map((s) => ({ ...s, status: s.status || 'P' }));
          syncRollInputs();
          renderSheet();
        } catch (ex) {
          if (seq !== attReqSeq) return;
          attSheet = [];
          attCanEdit = false;
          renderSheet();
          toast(ex.message, 'err');
        }
      };
      document.getElementById('at-load-grid').onclick = loadSheet;
      document.getElementById('at-cid').onchange = loadSheet;
      document.getElementById('at-d').onchange = loadSheet;
      document.getElementById('at-all-p').onclick = () => {
        attSheet.forEach((s) => { s.status = 'P'; });
        syncRollInputs();
        renderSheet();
      };
      document.getElementById('at-grid-save').onclick = async (e) => {
        const btn = e.currentTarget;
        const saveCid = attLoadedCid;
        const saveDate = attLoadedDate;
        if (!saveCid || !saveDate || saveCid !== +document.getElementById('at-cid').value || saveDate !== document.getElementById('at-d').value) {
          toast('Checklist out of date — reloading selected section.', 'err');
          await loadSheet();
          return;
        }
        const ab = attSheet.filter((s) => s.status === 'A').map((s) => s.roll_no);
        const lt = attSheet.filter((s) => s.status === 'L').map((s) => s.roll_no);
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/attendance/mark', { method: 'POST', body: JSON.stringify({ class_id: saveCid, date: saveDate, absent_rolls: ab, late_rolls: lt }) });
            showOut(res);
            if (attLoadedCid === saveCid && attLoadedDate === saveDate) {
              attMarked = attSheet.length;
              renderSheet();
            }
            toast(res.is_override ? 'Attendance saved (Emergency Override logged).' : 'Attendance saved.', 'ok');
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('att-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const parseR = (id) => document.getElementById(id).value.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => !isNaN(n));
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/attendance/mark', { method: 'POST', body: JSON.stringify({ class_id: +document.getElementById('at-cid').value, date: document.getElementById('at-d').value, absent_rolls: parseR('at-r'), late_rolls: parseR('at-lr') }) });
            showOut(res);
            await loadSheet();
            toast(res.is_override ? 'Attendance saved (Emergency Override logged).' : 'Attendance saved.', 'ok');
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('att-rep-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const [cn, sec] = document.getElementById('ar-cls').value.split('|');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_attendance_report', args: { class_name: cn, section: sec, start_date: document.getElementById('ar-s').value, end_date: document.getElementById('ar-e').value } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      loadSheet();
    } else if (state.opsTab === 'marks') {
      if (!state.classes.length) { body.innerHTML = '<p style="color:var(--bone-soft);">Add classes &amp; students first under Classes &amp; Students.</p>'; return; }
      const eligibleStudents = state.students.filter((s) => (s.is_active !== 0 && s.is_active !== false) && (isHead() || isCTOf(s.class_id)));
      body.innerHTML = `
        <div class="stack-md">
          <div class="grid-2">
            <form id="mk-f" class="stack-sm">
              <div class="row-between" style="flex-wrap:wrap;gap:6px;">
                <strong>Record Marks (Subject Teachers / Heads)</strong>
                <button type="button" id="mk-mode-toggle" class="btn btn--sm btn--outline">Quick JSON Paste</button>
              </div>
              <div class="grid-2">
                <div class="field"><label>Exam Name</label><input id="mk-ex" class="input" required placeholder="1st Summative" /></div>
                <div class="field"><label>Section</label><select id="mk-cls" class="select">${state.classes.map((c) => `<option value="${esc(c.class_name)}|${esc(c.section)}|${c.id}">${esc(c.class_name)}-${esc(c.section)}</option>`).join('')}</select></div>
              </div>
              <div class="grid-2">
                <div class="field"><label>Subject</label><input id="mk-sub" class="input" required placeholder="Mathematics" /></div>
                <div class="field"><label>Full Marks</label><input id="mk-fm" class="input" type="number" min="1" value="100" /></div>
              </div>
              <div id="mk-table-wrap" class="table-wrap" style="max-height:240px;overflow-y:auto;"></div>
              <div id="mk-json-wrap" class="field" hidden><label>Marks JSON (roll: marks)</label><input id="mk-json" class="input mono" placeholder='{"1": 88, "2": 74}' /></div>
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
      const mkTbl = document.getElementById('mk-table-wrap');
      const mkJsonWrap = document.getElementById('mk-json-wrap');
      const mkToggle = document.getElementById('mk-mode-toggle');
      const mkClsSel = document.getElementById('mk-cls');
      let mkJsonMode = false;
      const renderMarksTable = () => {
        if (!mkTbl || !mkClsSel) return;
        const cid = Number((mkClsSel.value.split('|')[2]) || 0);
        const rows = state.students.filter((s) => (s.is_active !== 0 && s.is_active !== false) && Number(s.class_id) === cid);
        const fm = Number(document.getElementById('mk-fm').value) || 100;
        mkTbl.innerHTML = rows.length
          ? `<table class="data-table"><thead><tr><th>Roll</th><th>Student</th><th id="mk-fm-hdr">Marks (/${fm})</th></tr></thead><tbody>${rows.map((s) => `<tr><td class="tabular"><strong>${s.roll_no}</strong></td><td>${esc(s.name)}</td><td style="width:110px;"><input class="input tabular" style="height:34px;" type="number" step="0.5" min="0" max="${fm}" data-mk-roll="${s.roll_no}" placeholder="—" aria-label="Marks for roll ${s.roll_no} ${esc(s.name)}" /></td></tr>`).join('')}</tbody></table>`
          : '<p style="font-size:12.5px;color:var(--bone-soft);">No students in this section yet.</p>';
      };
      renderMarksTable();
      if (mkClsSel) mkClsSel.onchange = renderMarksTable;
      const mkFmInp = document.getElementById('mk-fm');
      if (mkFmInp) mkFmInp.oninput = () => {
        const fm = Number(mkFmInp.value) || 100;
        const hdr = document.getElementById('mk-fm-hdr');
        if (hdr) hdr.textContent = `Marks (/${fm})`;
        document.querySelectorAll('[data-mk-roll]').forEach((inp) => { inp.max = String(fm); });
      };
      if (mkToggle) mkToggle.onclick = () => {
        mkJsonMode = !mkJsonMode;
        mkTbl.hidden = mkJsonMode;
        mkJsonWrap.hidden = !mkJsonMode;
        mkToggle.textContent = mkJsonMode ? 'Use Roll Table' : 'Quick JSON Paste';
      };
      document.getElementById('mk-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const [cn, sec] = mkClsSel.value.split('|');
        await withBusy(btn, async () => {
          try {
            let md = {};
            if (mkJsonMode) {
              md = JSON.parse(document.getElementById('mk-json').value || '{}');
            } else {
              document.querySelectorAll('[data-mk-roll]').forEach((inp) => {
                if (inp.value.trim() !== '') md[inp.dataset.mkRoll] = Number(inp.value);
              });
              if (!Object.keys(md).length) { toast('Enter marks for at least one student.', 'err'); return; }
            }
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'record_marks', args: { exam_name: document.getElementById('mk-ex').value.trim(), class_name: cn, section: sec, subject: document.getElementById('mk-sub').value.trim(), marks_dict: md, full_marks: +document.getElementById('mk-fm').value } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('ml-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const [cn, sec] = document.getElementById('ml-cls').value.split('|');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'generate_merit_list', args: { exam_name: document.getElementById('ml-ex').value.trim(), class_name: cn, section: sec } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      const rcf = document.getElementById('rc-f');
      if (rcf && eligibleStudents.length) rcf.onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_report_card_pdf', args: { student_id: +document.getElementById('rc-stu').value, exam_name: document.getElementById('rc-ex').value.trim() } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        });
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
            <div class="field"><label>Filter subject (optional)</label><input id="ss-sub" class="input" placeholder="Mathematics" /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('View Syllabus Summary', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;
      document.getElementById('sy-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const [cn, sec] = document.getElementById('sy-cls').value.split('|');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'update_syllabus_progress', args: { class_name: cn, section: sec, subject: document.getElementById('sy-sub').value.trim(), chapter_name: document.getElementById('sy-ch').value.trim(), status: document.getElementById('sy-st').value } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('sy-sum-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const rawCls = document.getElementById('ss-cls').value;
        const [cn, sec] = rawCls ? rawCls.split('|') : ['', ''];
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_syllabus_summary', args: { class_name: cn, section: sec, subject: document.getElementById('ss-sub').value.trim() } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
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
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        const [cn, sec] = document.getElementById('ea-cls').value.split('|');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'create_exam_schedule', args: { exam_name: document.getElementById('ea-n').value.trim(), schedule_list: [{ class_name: cn, section: sec, subject: document.getElementById('ea-sub').value.trim(), exam_date: document.getElementById('ea-d').value, start_time: document.getElementById('ea-st').value.trim() || '11:00', end_time: document.getElementById('ea-et').value.trim() || '12:30', room_no: document.getElementById('ea-rm').value.trim() }] } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('ex-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'allot_invigilators', args: { exam_name: document.getElementById('ex-n').value.trim(), teachers_per_room: +document.getElementById('ex-tpr').value } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('ex-pdf-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_invigilation_roster_pdf', args: { exam_name: document.getElementById('ex-pn').value.trim() } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
    } else if (state.opsTab === 'mdm') {
      const [istYr, istMo] = todayIstIso().split('-').map(Number);
      body.innerHTML = `
        <div class="stack-md">
          <div style="font-size:12.5px;color:var(--bone-soft);"><strong>Optional module</strong> — restricted to Admin, HM, TIC &amp; MDM In-Charge (SI/DI view read-only via Inspector Overview). Daily meal photos are kept for 7 days only under MDM Photos.</div>
          <form id="mdm-f" class="grid-4">
            <div class="field"><label>Date</label><input id="m-d" class="input" type="date" value="${todayIstIso()}" /></div>
            <div class="field"><label>Primary (I–V)</label><input id="m-p" class="input" type="number" min="0" value="0" /></div>
            <div class="field"><label>Upper Primary (VI–VIII)</label><input id="m-u" class="input" type="number" min="0" value="0" /></div>
            <div class="field"><label>Menu</label><input id="m-m" class="input" required placeholder="Rice, Dal, Egg Curry" /></div>
            <div>${splitCta('Log MDM', 'chartreuse', 'type="submit"')}</div>
          </form>
          <form id="mdm-sum-f" class="grid-3" style="border-top:1px solid var(--hairline);padding-top:14px;">
            <div class="field"><label>Month (1–12)</label><input id="ms-m" class="input" type="number" min="1" max="12" value="${istMo}" required /></div>
            <div class="field"><label>Year</label><input id="ms-y" class="input" type="number" min="2020" max="2099" value="${istYr}" required /></div>
            <div class="field" style="justify-content:flex-end;">${splitCta('Monthly MDM Summary', 'paper', 'type="submit"')}</div>
          </form>
        </div>`;
      document.getElementById('mdm-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'log_mid_day_meal', args: { date: document.getElementById('m-d').value, primary_count: +document.getElementById('m-p').value, upper_primary_count: +document.getElementById('m-u').value, menu: document.getElementById('m-m').value.trim() } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
      document.getElementById('mdm-sum-f').onsubmit = async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'get_monthly_mdm_summary', args: { month: +document.getElementById('ms-m').value, year: +document.getElementById('ms-y').value } }) });
            showOut(res);
          } catch (ex) { toast(ex.message, 'err'); }
        });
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
        const btn = e.currentTarget.querySelector('button[type="submit"]');
        await withBusy(btn, async () => {
          try {
            const res = await api('/api/tools/call', { method: 'POST', body: JSON.stringify({ tool: 'export_notice_pdf', args: { title: document.getElementById('n-t').value.trim(), notice_no: document.getElementById('n-no').value.trim(), date: document.getElementById('n-d').value, body_text: document.getElementById('n-b').value.trim() } }) });
            showOut(res); await loadWorkspaceData();
          } catch (ex) { toast(ex.message, 'err'); }
        });
      };
    }
  }

  // ==========================================================================
  // VIEW 6: PDF ARCHIVE
  // ==========================================================================
  function renderPdfs(main) {
    main.innerHTML = `
      <div class="stack-md">
        <div class="surface surface-moss stack-sm">
          <div class="row-between"><h1 style="font-size:22px;font-weight:600;color:var(--paper);">PDF Archive (Session ${esc(state.currentSession)})</h1><button type="button" id="pdf-ref" class="btn btn--sm btn--chartreuse">Refresh</button></div>
          <p style="font-size:12.5px;color:var(--bone-soft);">Click any row or <strong>View</strong> to read it right here without downloading.</p>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>Filename</th><th>Size</th><th>Modified</th><th>Action</th></tr></thead><tbody>
            ${state.pdfs.length === 0 ? '<tr><td colspan="4" style="color:var(--bone-soft);">No PDFs yet.</td></tr>' : state.pdfs.map((p) => `<tr class="pdf-row-btn" data-pview="${esc(p.filename)}"><td class="mono">${esc(p.filename)}</td><td>${esc(p.size_kb)} KB</td><td class="mono">${esc(p.modified)}</td><td><div class="row-wrap" style="flex-wrap:nowrap;"><button type="button" class="btn btn--sm btn--chartreuse" data-pview="${esc(p.filename)}">View</button><button type="button" class="btn btn--sm btn--outline" data-dl="${esc(p.filename)}">Download</button></div></td></tr>`).join('')}
          </tbody></table></div>
        </div>
        <div id="pdf-viewer-slot"></div>
      </div>`;
    const slot = document.getElementById('pdf-viewer-slot');
    let activeBlob = null;
    async function openInlinePdf(filename) {
      if (!slot || !filename) return;
      slot.innerHTML = `<div class="pdf-viewer-card"><div style="font-size:13px;color:var(--bone-soft);">Loading ${esc(filename)}…</div></div>`;
      if (window.WBLoader) window.WBLoader.show('Loading PDF…');
      try {
        const resp = await fetchWithTimeout(`${BRIDGE_URL}/api/pdfs/download/${encodeURIComponent(filename)}`, {
          cache: 'no-store',
          headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
        }, 60000);
        if (resp.status === 401) { handleAuthExpired('Session ended. Please sign in again.'); return; }
        if (!resp.ok) throw new Error(`Could not load PDF (${resp.status})`);
        if (activeBlob) { try { URL.revokeObjectURL(activeBlob); } catch (_) {} activeBlob = null; }
        const blob = new Blob([await resp.arrayBuffer()], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const tabUrl = URL.createObjectURL(blob);
        activeBlob = url;
        _activeBlobUrls.push(url);
        slot.innerHTML = `
          <div class="pdf-viewer-card">
            <div class="row-between" style="flex-wrap:wrap;gap:8px;">
              <strong class="mono" style="font-size:13px;color:var(--paper);">${esc(filename)}</strong>
              <div class="row-wrap">
                <a class="btn btn--sm btn--outline" href="${tabUrl}" target="_blank" rel="noopener noreferrer">Open in tab</a>
                <button type="button" class="btn btn--sm btn--chartreuse" id="pv-dl">Download</button>
                <button type="button" class="btn btn--sm btn--outline" id="pv-close">Close</button>
              </div>
            </div>
            <iframe class="pdf-viewer-frame" src="${url}#toolbar=1&navpanes=0" title="${esc(filename)}"></iframe>
          </div>`;
        document.getElementById('pv-dl').onclick = () => downloadPdf(filename);
        document.getElementById('pv-close').onclick = () => {
          slot.innerHTML = '';
          if (activeBlob) { try { URL.revokeObjectURL(activeBlob); } catch (_) {} activeBlob = null; }
        };
        slot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (ex) {
        slot.innerHTML = `<div class="notice-box">${esc(ex.message)}</div>`;
      } finally {
        if (window.WBLoader) window.WBLoader.hide();
      }
    }
    document.getElementById('pdf-ref').onclick = async () => { await loadWorkspaceData(); renderPdfs(main); };
    main.querySelectorAll('[data-pview]').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest('[data-dl]')) return;
        e.stopPropagation();
        openInlinePdf(el.dataset.pview);
      };
    });
    main.querySelectorAll('[data-dl]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); downloadPdf(b.dataset.dl); }; });
  }

  // ==========================================================================
  // VIEW 7: SESSIONS & READ-ONLY ARCHIVES (Admin / HM / TIC ONLY, Q3/Q10/Q14!)
  // ==========================================================================
  function renderSessions(main) {
    main.innerHTML = `
      ${isSuperAdmin() ? `
        <div class="surface surface-terracotta stack-sm">
          <div><h2 style="font-size:20px;font-weight:600;">Complete Session &amp; Start New Year Folder</h2><p style="font-size:13px;">Freezes <strong>${esc(state.currentSession)}</strong> untouched on Google Drive and creates a brand new Drive folder carrying over Posts, Accounts, Teachers, Classes &amp; CT-picked promoted/retained students. <strong>Blocked until 0 students remain Pending.</strong></p></div>
          ${isSuperAdmin() && state.brain && state.brain.drive && state.brain.drive.oauth_app_configured ? `
            <div class="row-between" style="flex-wrap:wrap;gap:8px;border-top:1px solid rgba(30,42,39,0.2);padding-top:10px;">
              <span style="font-size:12.5px;">School Code: <strong class="mono">${esc(state.schoolCode)}</strong> · Encrypted school registry</span>
              <button type="button" id="relink-drive-btn" class="btn btn--sm btn--outline-dark">Switch Google Drive</button>
            </div>
          ` : ''}
          ${state.pendingPromotionCount > 0 ? `<div class="notice-box">${state.pendingPromotionCount} student(s) are still marked <strong>Pending</strong>. Complete all CT promotion picks under Classes &amp; Students before closing this session.</div>` : `<div class="notice-box notice-box--ok">All active students have promotion decisions assigned and are ready to roll over.</div>`}
          <form id="comp-sess-form" class="row-wrap">
            <input id="new-sess-lbl" class="input mono" style="max-width:240px;background:var(--paper);color:var(--soil);" required placeholder="2027-28" ${state.pendingPromotionCount > 0 ? 'disabled' : ''} />
            ${splitCta('Complete Session', 'soil', `type="submit" ${state.pendingPromotionCount > 0 ? 'disabled' : ''}`)}
          </form>
        </div>` : ''}

      <div class="surface surface-moss stack-sm">
        <h1 style="font-size:22px;font-weight:600;color:var(--paper);">Sessions &amp; Read-Only Archive</h1>
        <div class="row-wrap">
          <select id="arch-lbl" class="select" style="max-width:200px;">${state.sessionsMeta.map((s) => `<option value="${esc(s.label)}" ${state.archiveLabel === s.label ? 'selected' : ''}>${esc(s.label)} (${esc(s.status)})</option>`).join('')}</select>
          <select id="arch-res" class="select" style="max-width:180px;">${(isInspector() ? ['students','teachers','mdm','diary','pdfs'] : ['students','teachers','mdm','diary','chats','audit','pdfs']).map((r) => `<option value="${r}" ${state.archiveResource === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}</select>
          <button type="button" id="arch-load" class="btn btn--sm btn--chartreuse">Load Read-Only Archive</button>
          ${state.archiveRows.length && state.archiveResource !== 'pdfs' ? '<button type="button" id="arch-csv" class="btn btn--sm btn--outline">Export CSV</button><button type="button" id="arch-print" class="btn btn--sm btn--outline">Print</button>' : ''}
        </div>
        ${state.archiveRows.length
          ? (state.archiveResource === 'pdfs'
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Archived PDF</th><th>Size</th><th>Action</th></tr></thead><tbody>${state.archiveRows.map((p) => `<tr><td class="mono">${esc(p.filename)}</td><td>${esc(p.size_kb)} KB</td><td><button type="button" class="btn btn--sm btn--chartreuse" data-adl="${esc(p.filename)}">Download</button></td></tr>`).join('')}</tbody></table></div>`
              : `<div class="surface surface-sand" style="padding:16px;">${renderRowsTable(state.archiveRows)}</div>`)
          : '<p style="font-size:12.5px;color:var(--bone-soft);">Select a session folder and click Load Read-Only Archive.</p>'}
      </div>`;

    const rlBtn = document.getElementById('relink-drive-btn');
    if (rlBtn) rlBtn.onclick = () => startAdminDriveRelink();
    const cs = document.getElementById('comp-sess-form');
    if (cs) cs.onsubmit = (e) => {
      e.preventDefault();
      const lbl = document.getElementById('new-sess-lbl').value.trim();
      openConfirmModal(
        `Complete Session '${state.currentSession}'?`,
        `This freezes '${state.currentSession}' as a read-only archive on Google Drive and starts brand new session folder '${lbl}'.`,
        'Complete Session',
        async () => {
          const res = await api('/api/sessions/complete', { method: 'POST', body: JSON.stringify({ new_session_label: lbl }) });
          toast(`Session → ${res.new_session}! Promoted: ${res.promoted}, Retained: ${res.retained}, Passed Out: ${res.passed_out || 0}, Unmapped kept: ${res.unmapped_kept || 0}`, 'ok');
          clearSessionState();
          render();
        },
      );
    };
    document.getElementById('arch-load').onclick = async (e) => {
      const btn = e.currentTarget;
      state.archiveLabel = document.getElementById('arch-lbl').value;
      state.archiveResource = document.getElementById('arch-res').value;
      await withBusy(btn, async () => {
        try {
          const res = await api(`/api/sessions/archive/${encodeURIComponent(state.archiveLabel)}/${encodeURIComponent(state.archiveResource)}`);
          state.archiveRows = res.rows || [];
          renderSessions(main);
        } catch (ex) { toast(ex.message, 'err'); }
      });
    };
    const archCsv = document.getElementById('arch-csv');
    const archPrt = document.getElementById('arch-print');
    if (archCsv || archPrt) {
      const keys = Array.from(new Set(state.archiveRows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : []))));
      const rows = state.archiveRows.map((r) => keys.map((k) => r[k]));
      if (archCsv) archCsv.onclick = () => exportCsv(`archive_${state.archiveLabel}_${state.archiveResource}.csv`, keys, rows);
      if (archPrt) archPrt.onclick = () => printTable(`Archive ${state.archiveLabel} — ${state.archiveResource.toUpperCase()}`, keys, rows);
    }
    main.querySelectorAll('[data-adl]').forEach((b) => {
      b.onclick = async () => {
        if (window.WBLoader) window.WBLoader.show('Downloading PDF…');
        try {
          const resp = await fetchWithTimeout(`${BRIDGE_URL}/api/sessions/archive/${encodeURIComponent(state.archiveLabel)}/pdf/${encodeURIComponent(b.dataset.adl)}`, {
            cache: 'no-store',
            headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
          }, 60000);
          if (resp.status === 401) { handleAuthExpired('Session ended. Please sign in again.'); return; }
          if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = url; a.download = b.dataset.adl;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          toast(`Downloaded ${b.dataset.adl}`, 'ok');
        } catch (ex) { toast(ex.message, 'err'); }
        finally { if (window.WBLoader) window.WBLoader.hide(); }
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
          <input id="aud-q" class="input" style="max-width:340px;height:36px;" placeholder="Filter by user, action, or IP" value="${esc(state.auditFilter)}" />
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

  consumeDriveCallbackParams();
  render();
  pollBridgeStatus();
})();
