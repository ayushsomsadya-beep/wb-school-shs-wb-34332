/*! WBYTPlayer - The Learners Group custom PW-style YouTube IFrame controller.
 *  - Pre-creates youtube-nocookie iframe with:
 *      controls=0, rel=0, iv_load_policy=3, playsinline=1, disablekb=1, enablejsapi=1
 *      referrerpolicy="strict-origin-when-cross-origin" (prevents Error 153)
 *      sandbox="allow-scripts allow-same-origin allow-presentation" (blocks popups/redirects)
 *  - Custom theme-matched bar: Play/Pause, Seek, Time, Speed (0.75x-2x), Mute/Volume, Fullscreen.
 *  - Auto replaces player with a clean "Lecture Finished" card on ENDED (hides YT end-screen wall).
 *  - Zero leaks: WBYTPlayer.destroy() clears timers and player instance immediately.
 */
(function (w, d) {
  'use strict';

  var YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  var apiPromise = null;
  var apiScript = null;
  var activeInstance = null;

  var YT_ERROR_MSG = {
    2: 'Invalid video ID. Ask your teacher to check the lecture link.',
    5: 'This video could not play in HTML5 mode here. Tap Retry to reload.',
    100: 'This lecture video was removed or marked Private.',
    101: 'The video owner disabled playback inside embedded players.',
    150: 'The video owner disabled playback inside embedded players.',
    153: 'Video player configuration was blocked by browser privacy settings. Tap Retry to reload.',
  };

  var ICO_PLAY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
  var ICO_PAUSE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  var ICO_VOL = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  var ICO_MUTE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
  var ICO_FS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  var ICO_REPLAY = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';

  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    var mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    var rr = String(r).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + rr : mm + ':' + rr;
  }

  function removeApiScript() {
    if (apiScript && apiScript.parentNode) {
      try { apiScript.parentNode.removeChild(apiScript); } catch (_) {}
    }
    apiScript = null;
  }

  function loadYouTubeApi() {
    if (w.YT && typeof w.YT.Player === 'function') return Promise.resolve(w.YT);
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(function (resolve, reject) {
      var done = false;
      var prev = w.onYouTubeIframeAPIReady;
      var timer = setTimeout(function () {
        if (!done) { done = true; apiPromise = null; removeApiScript(); reject(new Error('YouTube API timeout')); }
      }, 12000);
      w.onYouTubeIframeAPIReady = function () {
        if (typeof prev === 'function') { try { prev(); } catch (_) {} }
        if (!done) { done = true; clearTimeout(timer); resolve(w.YT); }
      };
      var sc = d.createElement('script');
      sc.src = 'https://www.youtube.com/iframe_api';
      sc.async = true;
      sc.onerror = function () {
        if (!done) { done = true; clearTimeout(timer); apiPromise = null; removeApiScript(); reject(new Error('YouTube API blocked')); }
      };
      apiScript = sc;
      d.head.appendChild(sc);
    });
    return apiPromise;
  }

  function buildEmbedSrc(videoId, useNativeControls) {
    var origin = '';
    try { if (w.location && /^https?:\/\//i.test(w.location.origin || '')) origin = w.location.origin; } catch (_) {}
    var qs = useNativeControls
      ? ['rel=0', 'iv_load_policy=3', 'playsinline=1']
      : ['enablejsapi=1', 'controls=0', 'rel=0', 'iv_load_policy=3', 'playsinline=1', 'disablekb=1', 'fs=0'];
    if (origin) qs.push('origin=' + encodeURIComponent(origin));
    return 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(videoId) + '?' + qs.join('&');
  }

  function destroy() {
    if (!activeInstance) return;
    var inst = activeInstance;
    activeInstance = null;
    inst.destroyed = true;
    if (inst.pollTimer) { clearInterval(inst.pollTimer); inst.pollTimer = 0; }
    if (inst.fsHandler) {
      d.removeEventListener('fullscreenchange', inst.fsHandler);
      d.removeEventListener('webkitfullscreenchange', inst.fsHandler);
    }
    if (inst.escHandler) {
      d.removeEventListener('keydown', inst.escHandler);
    }
    if (inst.cssFs) {
      inst.cssFs = false;
      d.body.style.overflow = inst.prevOverflow || '';
    }
    if (inst.player && typeof inst.player.destroy === 'function') {
      try { inst.player.destroy(); } catch (_) {}
    }
    inst.player = null;
  }

  function mount(container, opts) {
    destroy();
    if (!container || !opts) return null;
    var vid = String(opts.videoId || '').trim();
    if (!YT_ID_RE.test(vid)) return null;

    var title = String(opts.title || 'Lecture');
    var onDoubt = typeof opts.onDoubt === 'function' ? opts.onDoubt : null;
    var iframeId = 'wbyt-if-' + Date.now() + '-' + Math.floor(Math.random() * 9999);

    container.innerHTML = '';
    var shell = d.createElement('div');
    shell.className = 'wbyt-shell';

    var stage = d.createElement('div');
    stage.className = 'lecture-player-wrap';

    var iframe = d.createElement('iframe');
    iframe.id = iframeId;
    iframe.title = title;
    // Set referrerpolicy & sandbox BEFORE assigning src (prevents Error 153 & blocks popups/redirects)
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen');
    iframe.setAttribute('allowfullscreen', '');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    iframe.src = buildEmbedSrc(vid, false);
    stage.appendChild(iframe);

    var endOverlay = d.createElement('div');
    endOverlay.className = 'wbyt-overlay';
    endOverlay.hidden = true;
    endOverlay.innerHTML =
      '<div class="wbyt-overlay-card">' +
      '<div class="wbyt-overlay-title">Lecture finished</div>' +
      '<div class="wbyt-overlay-actions">' +
      '<button type="button" class="btn btn--sm btn--chartreuse" data-wbyt-replay>' + ICO_REPLAY + '<span>Replay</span></button>' +
      (onDoubt ? '<button type="button" class="btn btn--sm btn--outline" data-wbyt-doubt>Ask Doubt in Chat</button>' : '') +
      '</div></div>';
    stage.appendChild(endOverlay);

    var errOverlay = d.createElement('div');
    errOverlay.className = 'wbyt-overlay';
    errOverlay.hidden = true;
    errOverlay.innerHTML =
      '<div class="wbyt-overlay-card">' +
      '<div class="wbyt-overlay-title" data-wbyt-err-title>Video unavailable inside player</div>' +
      '<div class="wbyt-overlay-msg" data-wbyt-err-msg>The video owner may have disabled embedding, or the video is Private/deleted.</div>' +
      '<div class="wbyt-overlay-actions">' +
      '<button type="button" class="btn btn--sm btn--chartreuse" data-wbyt-retry>' + ICO_REPLAY + '<span>Retry</span></button>' +
      (onDoubt ? '<button type="button" class="btn btn--sm btn--outline" data-wbyt-err-doubt>Ask Doubt in Chat</button>' : '') +
      '</div></div>';
    stage.appendChild(errOverlay);

    var bar = d.createElement('div');
    bar.className = 'wbyt-bar';
    bar.innerHTML =
      '<button type="button" class="wbyt-btn" data-wbyt-play aria-label="Play" title="Play / Pause">' + ICO_PLAY + '</button>' +
      '<span class="wbyt-time mono" data-wbyt-cur>0:00</span>' +
      '<input type="range" class="wbyt-seek" data-wbyt-seek min="0" max="1000" value="0" aria-label="Seek video" />' +
      '<span class="wbyt-time mono" data-wbyt-dur>0:00</span>' +
      '<select class="wbyt-speed" data-wbyt-speed aria-label="Playback speed" title="Speed">' +
      '<option value="0.75">0.75x</option>' +
      '<option value="1" selected>1x</option>' +
      '<option value="1.25">1.25x</option>' +
      '<option value="1.5">1.5x</option>' +
      '<option value="2">2x</option>' +
      '</select>' +
      '<button type="button" class="wbyt-btn" data-wbyt-mute aria-label="Mute" title="Mute / Unmute">' + ICO_VOL + '</button>' +
      '<input type="range" class="wbyt-vol" data-wbyt-vol min="0" max="100" value="100" aria-label="Volume" />' +
      '<button type="button" class="wbyt-btn" data-wbyt-fs aria-label="Fullscreen" title="Fullscreen">' + ICO_FS + '</button>';

    shell.appendChild(stage);
    shell.appendChild(bar);
    container.appendChild(shell);

    var playBtn = bar.querySelector('[data-wbyt-play]');
    var curEl = bar.querySelector('[data-wbyt-cur]');
    var durEl = bar.querySelector('[data-wbyt-dur]');
    var seekEl = bar.querySelector('[data-wbyt-seek]');
    var speedEl = bar.querySelector('[data-wbyt-speed]');
    var muteBtn = bar.querySelector('[data-wbyt-mute]');
    var volEl = bar.querySelector('[data-wbyt-vol]');
    var fsBtn = bar.querySelector('[data-wbyt-fs]');
    var replayBtn = endOverlay.querySelector('[data-wbyt-replay]');
    var doubtBtn = endOverlay.querySelector('[data-wbyt-doubt]');
    var errTitleEl = errOverlay.querySelector('[data-wbyt-err-title]');
    var errMsgEl = errOverlay.querySelector('[data-wbyt-err-msg]');
    var retryBtn = errOverlay.querySelector('[data-wbyt-retry]');
    var errDoubtBtn = errOverlay.querySelector('[data-wbyt-err-doubt]');

    var inst = {
      player: null,
      ready: false,
      playing: false,
      seeking: false,
      destroyed: false,
      cssFs: false,
      prevOverflow: '',
      pollTimer: 0,
      fsHandler: null,
      escHandler: null,
    };
    activeInstance = inst;

    function enterCssFullscreen() {
      inst.cssFs = true;
      inst.prevOverflow = d.body.style.overflow;
      d.body.style.overflow = 'hidden';
      shell.classList.add('is-fullscreen');
      fsBtn.setAttribute('aria-label', 'Exit fullscreen');
    }
    function exitCssFullscreen() {
      if (!inst.cssFs) return;
      inst.cssFs = false;
      shell.classList.remove('is-fullscreen');
      fsBtn.setAttribute('aria-label', 'Fullscreen');
      d.body.style.overflow = inst.prevOverflow || '';
    }

    function syncPlayBtn() {
      playBtn.innerHTML = inst.playing ? ICO_PAUSE : ICO_PLAY;
      playBtn.setAttribute('aria-label', inst.playing ? 'Pause' : 'Play');
    }
    function syncMuteBtn() {
      var muted = false;
      try { muted = inst.player && inst.player.isMuted(); } catch (_) {}
      muteBtn.innerHTML = muted ? ICO_MUTE : ICO_VOL;
      muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    }
    function syncProgress() {
      if (inst.destroyed || !inst.ready || !inst.player || inst.seeking) return;
      try {
        var cur = inst.player.getCurrentTime() || 0;
        var dur = inst.player.getDuration() || 0;
        curEl.textContent = fmtTime(cur);
        durEl.textContent = fmtTime(dur);
        if (dur > 0) seekEl.value = String(Math.round((cur / dur) * 1000));
      } catch (_) {}
    }

    function setControlsEnabled(on) {
      playBtn.disabled = !on;
      seekEl.disabled = !on;
      speedEl.disabled = !on;
      muteBtn.disabled = !on;
      volEl.disabled = !on;
    }
    setControlsEnabled(false);

    playBtn.onclick = function () {
      if (!inst.ready || !inst.player) return;
      endOverlay.hidden = true;
      try {
        if (inst.playing) inst.player.pauseVideo();
        else inst.player.playVideo();
      } catch (_) {}
    };
    seekEl.addEventListener('input', function () {
      inst.seeking = true;
      if (!inst.ready || !inst.player) return;
      try {
        var dur = inst.player.getDuration() || 0;
        if (dur > 0) curEl.textContent = fmtTime((Number(seekEl.value) / 1000) * dur);
      } catch (_) {}
    });
    seekEl.addEventListener('change', function () {
      inst.seeking = false;
      if (!inst.ready || !inst.player) return;
      endOverlay.hidden = true;
      try {
        var dur = inst.player.getDuration() || 0;
        if (dur > 0) inst.player.seekTo((Number(seekEl.value) / 1000) * dur, true);
      } catch (_) {}
    });
    speedEl.onchange = function () {
      if (!inst.ready || !inst.player) return;
      try { inst.player.setPlaybackRate(Number(speedEl.value) || 1); } catch (_) {}
    };
    muteBtn.onclick = function () {
      if (!inst.ready || !inst.player) return;
      try {
        if (inst.player.isMuted()) {
          inst.player.unMute();
          if (Number(volEl.value) === 0) { volEl.value = '100'; inst.player.setVolume(100); }
        } else {
          inst.player.mute();
        }
        syncMuteBtn();
      } catch (_) {}
    };
    volEl.oninput = function () {
      if (!inst.ready || !inst.player) return;
      var v = Math.max(0, Math.min(100, Number(volEl.value) || 0));
      try {
        inst.player.setVolume(v);
        if (v === 0) inst.player.mute();
        else if (inst.player.isMuted()) inst.player.unMute();
        syncMuteBtn();
      } catch (_) {}
    };
    fsBtn.onclick = function () {
      var fsEl = d.fullscreenElement || d.webkitFullscreenElement;
      if (fsEl) {
        if (d.exitFullscreen) d.exitFullscreen().catch(function () {});
        else if (d.webkitExitFullscreen) d.webkitExitFullscreen();
      } else if (inst.cssFs) {
        exitCssFullscreen();
      } else if (shell.requestFullscreen) {
        shell.requestFullscreen().catch(enterCssFullscreen);
      } else if (shell.webkitRequestFullscreen) {
        try { shell.webkitRequestFullscreen(); } catch (_) { enterCssFullscreen(); }
      } else {
        enterCssFullscreen();
      }
    };
    if (replayBtn) {
      replayBtn.onclick = function () {
        endOverlay.hidden = true;
        if (!inst.ready || !inst.player) return;
        try { inst.player.seekTo(0, true); inst.player.playVideo(); } catch (_) {}
      };
    }
    if (doubtBtn && onDoubt) {
      doubtBtn.onclick = function () { onDoubt(); };
    }
    if (errDoubtBtn && onDoubt) {
      errDoubtBtn.onclick = function () { onDoubt(); };
    }
    if (retryBtn) {
      retryBtn.onclick = function () {
        errOverlay.hidden = true;
        mount(container, opts);
      };
    }

    inst.fsHandler = function () {
      var isFs = !!(d.fullscreenElement || d.webkitFullscreenElement) || inst.cssFs;
      shell.classList.toggle('is-fullscreen', isFs);
      fsBtn.setAttribute('aria-label', isFs ? 'Exit fullscreen' : 'Fullscreen');
    };
    inst.escHandler = function (ev) {
      if (ev.key === 'Escape' && inst.cssFs) exitCssFullscreen();
    };
    d.addEventListener('fullscreenchange', inst.fsHandler);
    d.addEventListener('webkitfullscreenchange', inst.fsHandler);
    d.addEventListener('keydown', inst.escHandler);

    loadYouTubeApi().then(function (YT) {
      if (inst.destroyed || !d.contains(iframe)) return;
      inst.player = new YT.Player(iframeId, {
        events: {
          onReady: function () {
            if (inst.destroyed) return;
            inst.ready = true;
            setControlsEnabled(true);
            try { volEl.value = String(inst.player.getVolume() || 100); } catch (_) {}
            syncMuteBtn();
            syncProgress();
            inst.pollTimer = setInterval(syncProgress, 250);
          },
          onStateChange: function (ev) {
            if (inst.destroyed) return;
            var st = ev ? ev.data : -1;
            if (st === YT.PlayerState.PLAYING) {
              inst.playing = true;
              endOverlay.hidden = true;
              errOverlay.hidden = true;
            } else if (st === YT.PlayerState.PAUSED) {
              inst.playing = false;
            } else if (st === YT.PlayerState.ENDED) {
              inst.playing = false;
              endOverlay.hidden = false;
            }
            syncPlayBtn();
            syncProgress();
          },
          onError: function (ev) {
            if (inst.destroyed) return;
            inst.playing = false;
            syncPlayBtn();
            var code = ev && typeof ev.data === 'number' ? ev.data : 0;
            if (errTitleEl) errTitleEl.textContent = code ? ('Video unavailable (Error ' + code + ')') : 'Video unavailable inside player';
            if (errMsgEl) errMsgEl.textContent = YT_ERROR_MSG[code] || 'The video could not be loaded right now. Check your connection and tap Retry.';
            errOverlay.hidden = false;
          },
        },
      });
    }).catch(function () {
      // Graceful fallback: rebuild iframe with native controls enabled inside sandbox when IFrame API fails/times out
      if (!inst.destroyed && d.contains(iframe)) {
        bar.hidden = true;
        iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
        iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
        iframe.src = buildEmbedSrc(vid, true);
      }
    });

    return inst;
  }

  w.WBYTPlayer = { mount: mount, destroy: destroy, _fmtTime: fmtTime, _buildEmbedSrc: buildEmbedSrc };
})(window, document);
