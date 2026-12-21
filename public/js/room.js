// TutorCall room: Agora video + realtime chat / whiteboard / notes over WebSocket.
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const params = new URLSearchParams(location.search);
  const roomId = (params.get('r') || '').replace(/[^a-z0-9]/gi, '');
  const hostKey = localStorage.getItem('tc_host_' + roomId) || '';

  // ---------- state ----------
  let roomInfo = null;
  let session = null;            // { appId, channel, uid, sig, token }
  let me = null;                 // { uid, name, role } as confirmed by the server
  let myName = '';
  let ws = null, wsOpen = false, leaving = false;
  let rosterList = [];
  let rosterMap = new Map();
  let client = null;
  let micTrack = null, camTrack = null, screenTrack = null;
  let micOn = true, camOn = true, myHand = false, sharing = false, lite = false;
  let startedAt = 0, timerId = null, volumeId = null;
  let previewPromise = Promise.resolve();
  let unread = 0, activeTab = 'board';
  const remoteState = new Map(); // uid -> { video, audio }
  const chatLog = [];
  let notes = [];

  const stage = $('#stage');

  // ---------- small helpers ----------
  const safe = (fn) => { try { const r = fn(); if (r && r.catch) r.catch(() => {}); } catch { /* ignore */ } };
  const initials = (name) =>
    String(name || '?').split(/\s+/).filter((w) => w && !/^(mr|mrs|ms|dr|prof)\.?$/i.test(w))
      .map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const pad = (n) => String(n).padStart(2, '0');

  let toastTimer = null;
  function toast(text, actionLabel, action) {
    const el = $('#toast');
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    el.appendChild(span);
    if (actionLabel) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = actionLabel;
      b.onclick = () => { el.hidden = true; action && action(); };
      el.appendChild(b);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, actionLabel ? 10000 : 4000);
  }

  // ---------- static icons ----------
  $('#backBtn').innerHTML = icon('back');
  $('#inviteBtn').innerHTML = icon('share') + '<span class="lbl">Invite</span>';
  $('#waitInvite').innerHTML = icon('link') + ' Copy invite link';
  $('#liteBtn').innerHTML = icon('zap') + '<span class="lbl-long">3G Lite:&nbsp;</span><span id="liteState">Off</span>';
  $('#shieldIco').innerHTML = icon('shield');
  $('#liteBtn').setAttribute('aria-label', 'Toggle 3G Lite data saver');
  $('#inviteBtn').setAttribute('aria-label', 'Share invite link');
  $('#tabBoard').innerHTML = icon('board') + ' Live Board';
  $('#tabChat').innerHTML = icon('chat') + ' Session Chat <span class="count" id="unread" hidden>0</span>';
  $('#eraserBtn').innerHTML = icon('eraser') + ' Eraser';
  $('#clearBtn').innerHTML = icon('trash') + ' Clear';
  $('#addNoteBtn').innerHTML = icon('note') + ' Add Note';
  $('#saveBoardBtn').innerHTML = icon('download') + ' Save Board';
  $('#sendBtn').innerHTML = icon('send');
  $('#pvMic').innerHTML = icon('mic');
  $('#pvCam').innerHTML = icon('video');

  // ---------- controls ----------
  const micBtn = $('#micBtn'), camBtn = $('#camBtn'), handBtn = $('#handBtn');
  const screenBtn = $('#screenBtn'), boardBtn = $('#boardBtn'), endBtn = $('#endBtn');

  function renderControls() {
    const mk = (btn, ico, label) => { btn.innerHTML = icon(ico) + '<span>' + label + '</span>'; };
    mk(micBtn, micOn && micTrack ? 'mic' : 'micOff', !micTrack ? 'No mic' : micOn ? 'Mute' : 'Unmute');
    micBtn.classList.toggle('off', !micOn || !micTrack);
    micBtn.disabled = !micTrack;
    mk(camBtn, camOn && camTrack ? 'video' : 'videoOff', !camTrack ? 'No camera' : camOn ? 'Video' : 'Start video');
    camBtn.classList.toggle('off', !camOn || !camTrack);
    camBtn.disabled = !camTrack;
    mk(handBtn, 'hand', myHand ? '<span class="lg">Lower </span>Hand' : '<span class="lg">Raise </span>Hand');
    handBtn.classList.toggle('active', myHand);
    mk(screenBtn, 'screen', sharing ? 'Stop Share' : 'Share');
    screenBtn.classList.toggle('active', sharing);
    screenBtn.hidden = !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    mk(boardBtn, 'board', 'Board');
    mk(endBtn, 'phone', me && me.role === 'tutor' ? 'End' : 'Leave');
    // lobby buttons
    $('#pvMic').classList.toggle('off', !micOn || !micTrack);
    $('#pvMic').innerHTML = icon(micOn && micTrack ? 'mic' : 'micOff');
    $('#pvCam').classList.toggle('off', !camOn || !camTrack);
    $('#pvCam').innerHTML = icon(camOn && camTrack ? 'video' : 'videoOff');
    if (me) refreshTile(session.uid);
  }

  // A track that was off when joining is published the first time it is turned on.
  const isPublished = (t) => !!client && client.localTracks.includes(t);
  async function publishIfNeeded(track) {
    if (!client || client.connectionState !== 'CONNECTED' || isPublished(track)) return;
    await client.publish(track);
  }
  async function toggleMic() {
    if (!micTrack) return;
    micOn = !micOn;
    renderControls();
    try {
      await micTrack.setEnabled(micOn);
      if (micOn) await publishIfNeeded(micTrack);
    } catch { toast('Could not change the microphone. Try again.'); }
  }
  async function toggleCam() {
    if (!camTrack) return;
    camOn = !camOn;
    renderControls();
    try {
      await camTrack.setEnabled(camOn);
      if (camOn && !sharing) {
        await publishIfNeeded(camTrack);
        const box = me ? tileVideo(session.uid) : $('#pvVideo');
        if (box) camTrack.play(box, { mirror: true });
      }
    } catch { toast('Could not change the camera. Try again.'); }
  }
  micBtn.onclick = $('#pvMic').onclick = toggleMic;
  camBtn.onclick = $('#pvCam').onclick = () => { toggleCam(); updatePreviewMsg(); };

  handBtn.onclick = () => {
    myHand = !myHand;
    wsSend({ type: 'hand', up: myHand });
    renderControls();
  };
  boardBtn.onclick = () => { selectTab('board'); $('#panel').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  screenBtn.onclick = () => (screenTrack ? stopScreen() : startScreen());

  endBtn.onclick = () => {
    if (me && me.role === 'tutor') {
      if (confirm('End the session for everyone?')) wsSend({ type: 'endRoom' });
    } else if (confirm('Leave the session?')) {
      leave('left');
    }
  };

  // ---------- invite ----------
  function inviteLink() { return location.origin + '/room.html?r=' + encodeURIComponent(roomId); }
  async function invite() {
    const url = inviteLink();
    const title = roomInfo ? roomInfo.title : 'Tutoring session';
    try {
      if (navigator.share) { await navigator.share({ title, text: 'Join my tutoring session: ' + title, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
    catch { prompt('Copy this invite link:', url); }
  }
  $('#inviteBtn').onclick = invite;
  $('#waitInvite').onclick = invite;

  // ---------- tabs ----------
  function selectTab(name) {
    activeTab = name;
    $('#tabBoard').setAttribute('aria-selected', name === 'board');
    $('#tabChat').setAttribute('aria-selected', name === 'chat');
    $('#paneBoard').classList.toggle('show', name === 'board');
    $('#paneChat').classList.toggle('show', name === 'chat');
    if (name === 'chat') {
      unread = 0; renderUnread();
      const m = $('#msgs'); m.scrollTop = m.scrollHeight;
    } else {
      requestAnimationFrame(resizeBoard);
    }
  }
  function renderUnread() {
    const u = $('#unread');
    u.hidden = unread === 0;
    u.textContent = unread;
  }
  $('#tabBoard').onclick = () => selectTab('board');
  $('#tabChat').onclick = () => selectTab('chat');

  // ---------- tiles ----------
  function ensureTile(uid, local) {
    let t = stage.querySelector('.tile[data-uid="' + uid + '"]');
    if (t) return t;
    t = document.createElement('div');
    t.className = 'tile ' + (local ? 'self' : 'remote') + ' novideo';
    t.dataset.uid = uid;
    t.innerHTML =
      '<div class="video"></div>' +
      '<div class="avatar"><span></span></div>' +
      '<div class="nameplate"><div class="who"><div class="name"><span class="nm"></span></div><div class="role"></div></div>' +
      '<div class="right" style="display:flex;gap:8px;align-items:center"><span class="tag" hidden></span><span class="flags"></span></div></div>';
    stage.appendChild(t);
    return t;
  }
  const tileVideo = (uid) => stage.querySelector('.tile[data-uid="' + uid + '"] .video');

  function updateLayout() {
    const remotes = stage.querySelectorAll('.tile.remote').length;
    const group = roomInfo && roomInfo.mode === 'group';
    stage.classList.toggle('pip', !group);
    stage.classList.toggle('grid', !!group);
    stage.dataset.count = String(remotes + 1);
    $('#waiting').hidden = remotes > 0;
  }

  function refreshTile(uid) {
    const t = stage.querySelector('.tile[data-uid="' + uid + '"]');
    if (!t) return;
    const isSelf = t.classList.contains('self');
    const info = isSelf
      ? { name: (me && me.name) || myName || 'You', role: me && me.role, hand: myHand, screen: sharing }
      : (rosterMap.get(uid) || { name: 'Participant', role: 'student' });
    const st = isSelf
      ? { video: (camOn && !!camTrack) || sharing, audio: micOn && !!micTrack }
      : (remoteState.get(uid) || { video: false, audio: false });

    t.querySelector('.nm').textContent = isSelf ? info.name + ' (You)' : info.name;
    t.querySelector('.avatar span').textContent = initials(info.name);
    const roleLabel = info.role === 'tutor' ? 'Tutor' : 'Student';
    t.querySelector('.role').textContent = roleLabel + (t.classList.contains('speaking') ? ' · Speaking now' : '');

    const tag = t.querySelector('.tag');
    const showTag = info.role === 'tutor' && roomInfo && roomInfo.topic && roomInfo.topic !== 'General';
    tag.hidden = !showTag;
    if (showTag) tag.textContent = roomInfo.topic;

    const flags = t.querySelector('.flags');
    flags.innerHTML = '';
    if (info.hand) { const f = document.createElement('span'); f.className = 'flag hand'; f.textContent = '✋'; f.title = 'Hand raised';
      if (!isSelf && me && me.role === 'tutor') {
        f.title = 'Tap to lower this hand';
        f.style.cursor = 'pointer';
        f.onclick = () => wsSend({ type: 'lowerHand', uid });
      }
      flags.appendChild(f); }
    if (!st.audio) { const f = document.createElement('span'); f.className = 'flag'; f.title = 'Muted'; f.innerHTML = icon('micOff'); flags.appendChild(f); }

    t.classList.toggle('novideo', !st.video);
    t.classList.toggle('screen', !!info.screen);
  }
  const refreshAllTiles = () => stage.querySelectorAll('.tile').forEach((t) => refreshTile(Number(t.dataset.uid)));

  function removeTile(uid) {
    const t = stage.querySelector('.tile[data-uid="' + uid + '"]');
    if (t) t.remove();
    remoteState.delete(uid);
    updateLayout();
  }

  // Speaking indicator: poll audio levels (more responsive than the SDK's 2s callback).
  function startVolumePoll() {
    volumeId = setInterval(() => {
      if (!client) return;
      const changed = [];
      const set = (uid, on) => {
        const t = stage.querySelector('.tile[data-uid="' + uid + '"]');
        if (t && t.classList.contains('speaking') !== on) { t.classList.toggle('speaking', on); changed.push(uid); }
      };
      set(session.uid, !!(micTrack && micOn && micTrack.getVolumeLevel() > 0.1));
      client.remoteUsers.forEach((u) => set(u.uid, !!(u.audioTrack && u.audioTrack.getVolumeLevel() > 0.06)));
      changed.forEach(refreshTile);
    }, 350);
  }

  // ---------- Agora ----------
  async function fetchToken(renew) {
    const body = { roomId };
    if (hostKey) body.hostKey = hostKey;
    if (renew && session) { body.uid = session.uid; body.sig = session.sig; }
    const res = await fetch('/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Could not get a session token.'); e.status = res.status; throw e; }
    return data;
  }

  async function renewToken() {
    try {
      const t = await fetchToken(true);
      session.token = t.token;
      await client.renewToken(t.token);
    } catch (e) { toast('Could not refresh your session. Try rejoining if the call drops.'); }
  }

  function applyStreamType(uid) {
    safe(() => client.setRemoteVideoStreamType(uid, lite ? 1 : 0));
    safe(() => client.setStreamFallbackOption(uid, 2)); // fall back to low video, then audio-only
  }

  function wireClient() {
    client.on('user-joined', (user) => { ensureTile(user.uid, false); updateLayout(); refreshTile(user.uid); });

    client.on('user-published', async (user, mediaType) => {
      try { await client.subscribe(user, mediaType); } catch (e) { console.warn('subscribe failed', e); return; }
      ensureTile(user.uid, false);
      updateLayout();
      const st = remoteState.get(user.uid) || { video: false, audio: false };
      if (mediaType === 'video') {
        st.video = true;
        remoteState.set(user.uid, st);
        user.videoTrack.play(tileVideo(user.uid));
        applyStreamType(user.uid);
      } else if (mediaType === 'audio') {
        st.audio = true;
        remoteState.set(user.uid, st);
        user.audioTrack.play();
      }
      refreshTile(user.uid);
    });

    client.on('user-unpublished', (user, mediaType) => {
      const st = remoteState.get(user.uid) || { video: false, audio: false };
      st[mediaType] = false;
      remoteState.set(user.uid, st);
      refreshTile(user.uid);
    });

    client.on('user-info-updated', (uid, msg) => {
      const st = remoteState.get(uid) || { video: false, audio: false };
      if (msg === 'mute-video') st.video = false;
      if (msg === 'unmute-video') st.video = true;
      if (msg === 'mute-audio') st.audio = false;
      if (msg === 'unmute-audio') st.audio = true;
      remoteState.set(uid, st);
      refreshTile(uid);
    });

    client.on('user-left', (user) => removeTile(user.uid));

    client.on('network-quality', onNetQuality);
    client.on('token-privilege-will-expire', renewToken);
    client.on('token-privilege-did-expire', renewToken);

    let wasReconnecting = false;
    client.on('connection-state-change', (cur) => {
      if (leaving) return;
      if (cur === 'RECONNECTING') { wasReconnecting = true; toast('Connection lost. Reconnecting…'); }
      if (cur === 'CONNECTED' && wasReconnecting) { wasReconnecting = false; toast('Back online.'); }
      if (cur === 'DISCONNECTED') toast('You were disconnected from the call.', 'Rejoin', () => location.reload());
    });
  }

  // Network badge + suggestion to switch on 3G Lite.
  let weakCount = 0, suggestedLite = false;
  function onNetQuality(q) {
    const worst = Math.max(q.uplinkNetworkQuality || 0, q.downlinkNetworkQuality || 0);
    const label = worst === 0 ? 'Checking' : worst <= 2 ? 'Clear' : worst === 3 ? 'Fair' : 'Weak';
    const type = navigator.connection && navigator.connection.effectiveType ? navigator.connection.effectiveType.toUpperCase() : '';
    $('#netText').textContent = (type ? type + ' · ' : '') + label;
    const b = $('#netBadge');
    b.classList.toggle('fair', worst === 3);
    b.classList.toggle('weak', worst >= 4);
    weakCount = worst >= 4 ? weakCount + 1 : 0;
    if (weakCount >= 3 && !lite && !suggestedLite) {
      suggestedLite = true;
      toast('Your connection looks weak.', 'Turn on 3G Lite', () => setLite(true));
    }
  }

  async function setLite(on) {
    lite = on;
    const btn = $('#liteBtn');
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    $('#liteState').textContent = on ? 'On' : 'Off';
    if (camTrack) {
      safe(() => camTrack.setEncoderConfiguration(
        on ? { width: 320, height: 240, frameRate: 15, bitrateMin: 60, bitrateMax: 180 } : '480p_1'
      ));
    }
    if (client) client.remoteUsers.forEach((u) => applyStreamType(u.uid));
    toast(on ? '3G Lite is on: lower video quality to save data.' : '3G Lite is off.');
  }
  $('#liteBtn').onclick = () => setLite(!lite);

  // Screen share (replaces the camera stream while sharing).
  async function startScreen() {
    if (!client || screenTrack) return;
    try {
      screenTrack = await AgoraRTC.createScreenVideoTrack({ encoderConfig: '720p_1', optimizationMode: 'detail' }, 'disable');
    } catch (e) {
      screenTrack = null;
      if (!e || (e.code !== 'PERMISSION_DENIED' && e.name !== 'NotAllowedError')) toast('Could not start screen sharing.');
      return;
    }
    const st = screenTrack;
    st.on('track-ended', stopScreen);
    try {
      if (camTrack && isPublished(camTrack)) await client.unpublish(camTrack);
      await client.publish(st);
    } catch (e) { toast('Could not publish your screen.'); screenTrack = null; st.close(); if (camTrack && camOn) safe(() => publishIfNeeded(camTrack)); return; }
    sharing = true;
    if (camTrack) camTrack.stop();
    st.play(tileVideo(session.uid), { fit: 'contain' });
    wsSend({ type: 'screen', on: true });
    renderControls();
  }
  async function stopScreen() {
    if (!screenTrack) return;
    const st = screenTrack;
    screenTrack = null; sharing = false;
    try { await client.unpublish(st); } catch { /* ignore */ }
    st.close();
    if (camTrack) {
      try { if (camOn) await publishIfNeeded(camTrack); } catch { /* ignore */ }
      camTrack.play(tileVideo(session.uid), { mirror: true });
    }
    wsSend({ type: 'screen', on: false });
    renderControls();
  }

  // ---------- keep the screen on during a lesson ----------
  async function keepAwake() {
    if (leaving || !startedAt || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
    try { await navigator.wakeLock.request('screen'); } catch { /* e.g. battery saver */ }
  }
  document.addEventListener('visibilitychange', keepAwake);

  // ---------- lobby ----------
  function updatePreviewMsg() {
    const msg = $('#pvMsg');
    if (!camTrack) { msg.hidden = false; msg.textContent = 'No camera available. You can still join with audio.'; }
    else if (!camOn) { msg.hidden = false; msg.textContent = 'Camera is off'; }
    else msg.hidden = true;
  }

  async function preparePreview() {
    if (!window.isSecureContext) {
      $('#pvMsg').textContent = 'Camera and microphone need a secure connection (https:// or localhost).';
      return;
    }
    const audioCfg = { AEC: true, ANS: true, AGC: true };
    try {
      [micTrack, camTrack] = await AgoraRTC.createMicrophoneAndCameraTracks(audioCfg, { encoderConfig: '480p_1' });
    } catch (e) {
      micTrack = await AgoraRTC.createMicrophoneAudioTrack(audioCfg).catch(() => null);
      camTrack = await AgoraRTC.createCameraVideoTrack({ encoderConfig: '480p_1' }).catch(() => null);
    }
    if (camTrack) camTrack.play($('#pvVideo'), { mirror: true });
    updatePreviewMsg();
    if (!micTrack && !camTrack) {
      $('#pvMsg').hidden = false;
      $('#pvMsg').textContent = 'Camera and microphone are blocked. Allow access in your browser settings to be seen and heard. You can still join to watch and chat.';
    }
    renderControls();
  }

  async function init() {
    if (!roomId) return showEnd('error', 'No session link', 'Open the link your tutor sent you, or start a new session from the home page.');
    renderControls();
    $('#nameInput').value = localStorage.getItem('tc_name') || '';
    try {
      const res = await fetch('/api/rooms/' + roomId);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return showEnd(res.status === 410 ? 'ended' : 'error', res.status === 410 ? 'Session ended' : 'Session not found', data.error || 'Check the link and try again.');
      roomInfo = data.room;
    } catch { return showEnd('error', 'Cannot reach the server', 'Check your internet connection and refresh the page.'); }

    document.title = roomInfo.title + ' · TutorCall';
    $('#roomTitle').textContent = roomInfo.title;
    $('#roomSub').textContent = (roomInfo.mode === 'one' ? '1-on-1 Coaching' : 'Group class') + ' · ' + roomInfo.topic;
    $('#lessonTitle').textContent = roomInfo.title;
    $('#lessonSub').textContent = roomInfo.topic;
    $('#lobbyTitle').textContent = roomInfo.title;
    $('#lobbyMeta').textContent = roomInfo.topic + ' · ' + (roomInfo.mode === 'one' ? '1-on-1 coaching' : 'Group class (up to ' + roomInfo.max + ' people)');
    const chips = $('#lobbyChips');
    const chip = (t, cls) => { const s = document.createElement('span'); s.className = 'pill ' + (cls || ''); s.textContent = t; chips.appendChild(s); };
    chip(hostKey ? 'You are the tutor' : 'Joining as a learner', 'ghost');
    chip(roomInfo.count + ' of ' + roomInfo.max + ' in the room');
    renderRosterCount();
    updateLayout();

    if (roomInfo.count >= roomInfo.max && !hostKey) {
      $('#lobbyErr').textContent = 'This room is full right now. Try again in a moment.';
    }
    $('#joinBtn').disabled = false;
    previewPromise = preparePreview();
  }

  $('#joinBtn').onclick = join;
  $('#nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

  async function join() {
    const name = $('#nameInput').value.trim();
    const err = $('#lobbyErr');
    err.textContent = '';
    if (!name) { err.textContent = 'Please enter your name.'; $('#nameInput').focus(); return; }
    myName = name;
    localStorage.setItem('tc_name', name);
    const btn = $('#joinBtn');
    btn.disabled = true; btn.textContent = 'Joining…';
    try {
      await previewPromise;
      session = await fetchToken(!!session); // a retry reuses the same seat
      client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      wireClient();
      await client.join(session.appId, session.channel, session.token, session.uid);
      safe(() => client.enableDualStream());
      const tracks = [micTrack, camTrack].filter((t) => t && t.enabled);
      if (tracks.length) await client.publish(tracks);
    } catch (e) {
      btn.disabled = false; btn.textContent = 'Join session';
      err.textContent = e && e.status === 409 ? 'This room is full right now.' : (e && e.message) || 'Could not join. Please try again.';
      if (client) { safe(() => client.leave()); client = null; }
      return;
    }

    // joined: switch from lobby to the call UI
    ensureTile(session.uid, true);
    if (camTrack) camTrack.play(tileVideo(session.uid), { mirror: true });
    $('#lobbyOverlay').hidden = true;
    updateLayout();
    renderControls();
    connectWS();
    startVolumePoll();
    startedAt = Date.now();
    keepAwake();
    timerId = setInterval(tick, 1000);
    tick();
    if (lite && camTrack) setLite(true);
    renderRosterCount();
  }

  function tick() {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    $('#timer').textContent = (h ? h + ':' + pad(m) : pad(m)) + ':' + pad(s % 60);
  }

  // ---------- WebSocket (chat, board, notes, roster) ----------
  function wsSend(obj) { if (ws && wsOpen) ws.send(JSON.stringify(obj)); }
  function setSync(ok) {
    const p = $('#syncPill');
    p.textContent = ok ? 'Synced' : 'Reconnecting…';
    p.classList.toggle('bad', !ok);
  }

  function connectWS() {
    if (leaving) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host + '/ws');
    ws.onopen = () => {
      wsOpen = true; setSync(true);
      ws.send(JSON.stringify({ type: 'join', roomId, uid: session.uid, sig: session.sig, name: myName, hostKey }));
    };
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } onWS(m); };
    ws.onclose = () => { wsOpen = false; if (!leaving) { setSync(false); setTimeout(connectWS, 1500); } };
  }

  function onWS(m) {
    switch (m.type) {
      case 'welcome':
        me = m.me;
        roomInfo = m.room;
        setRoster(m.roster);
        strokes = m.board || []; redrawBoard();
        notes = m.notes || []; renderNotes();
        $('#msgs').innerHTML = ''; chatLog.length = 0;
        (m.chat || []).forEach((c) => addMsg(c, true));
        $('#clearBtn').hidden = me.role !== 'tutor';
        if (myHand) wsSend({ type: 'hand', up: true });
        if (sharing) wsSend({ type: 'screen', on: true });
        renderControls();
        refreshAllTiles();
        break;
      case 'roster':
        setRoster(m.roster);
        if (m.joined) addSys(m.joined + ' joined');
        if (m.left) addSys(m.left + ' left');
        break;
      case 'chat': addMsg(m); break;
      case 'stroke': strokes.push(m.stroke); drawSeg(m.stroke); break;
      case 'clearBoard': strokes = []; redrawBoard(); toast('The tutor cleared the board.'); break;
      case 'note': notes.push(m.note); renderNotes(); break;
      case 'lowerHand': myHand = false; renderControls(); toast('The tutor lowered your hand.'); break;
      case 'ended': leave('ended'); break;
      case 'error':
        if (m.fatal) leave('error', m.error);
        else toast(m.error || 'Something went wrong.');
        break;
    }
  }

  function setRoster(list) {
    rosterList = list || [];
    rosterMap = new Map(rosterList.map((r) => [r.uid, r]));
    renderRosterCount();
    refreshAllTiles();
  }
  function renderRosterCount() {
    const n = Math.max(rosterList.length, 1);
    $('#peopleCount').innerHTML = icon('users') + '<span id="peopleN">' + n + '</span>';
  }

  // ---------- chat ----------
  function addSys(text) {
    const el = document.createElement('div');
    el.className = 'msg sys';
    el.textContent = text;
    const box = $('#msgs');
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
  }
  function addMsg(m, silent) {
    chatLog.push(m);
    const mine = session && m.uid === session.uid;
    const el = document.createElement('div');
    el.className = 'msg' + (mine ? ' me' : '');
    const small = document.createElement('small');
    small.textContent = mine ? 'You' : m.from;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = (m.role === 'tutor' && !mine ? 'Tutor · ' : '') + fmtTime(m.at);
    small.appendChild(t);
    const body = document.createElement('div');
    body.textContent = m.text;
    el.append(small, body);
    const box = $('#msgs');
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    if (!mine && !silent && activeTab !== 'chat') { unread++; renderUnread(); }
  }
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text) return;
    if (!wsOpen) { toast('Chat is reconnecting. Try again in a moment.'); return; }
    wsSend({ type: 'chat', text });
    input.value = '';
  });

  // ---------- notes ----------
  function renderNotes() {
    const ul = $('#notesList');
    ul.innerHTML = '';
    notes.forEach((n) => {
      const li = document.createElement('li');
      const s = document.createElement('small');
      s.textContent = n.by + ' · ' + fmtTime(n.at);
      const d = document.createElement('div');
      d.textContent = n.text;
      li.append(s, d);
      ul.appendChild(li);
    });
    $('#notesEmpty').hidden = notes.length > 0;
  }
  $('#addNoteBtn').onclick = () => {
    const f = $('#noteForm');
    f.hidden = !f.hidden;
    if (!f.hidden) { $('#noteInput').focus(); f.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  };
  $('#noteForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#noteInput').value.trim();
    if (!v) return;
    wsSend({ type: 'note', text: v });
    $('#noteInput').value = '';
  });

  // ---------- whiteboard ----------
  const canvas = $('#board');
  const ctx = canvas.getContext('2d');
  let strokes = [];
  let penColor = '#0f3d2e', eraser = false, drawing = false, last = null;

  function drawSeg(s) {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    ctx.save();
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = s.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, (s.size / 800) * w);
    ctx.beginPath();
    ctx.moveTo(s.x0 * w, s.y0 * h);
    ctx.lineTo(s.x1 * w, s.y1 * h);
    ctx.stroke();
    ctx.restore();
  }
  function redrawBoard() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    strokes.forEach(drawSeg);
  }
  function resizeBoard() {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    redrawBoard();
  }
  if (window.ResizeObserver) new ResizeObserver(resizeBoard).observe(canvas);
  window.addEventListener('resize', resizeBoard);

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  function segment(a, b) {
    const size = Number($('#penSize').value) * (eraser ? 4 : 1);
    const s = { x0: a.x, y0: a.y, x1: b.x, y1: b.y, color: penColor, size, erase: eraser };
    strokes.push(s);
    drawSeg(s);
    wsSend({ type: 'stroke', stroke: s });
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!wsOpen) { toast('Board is reconnecting…'); return; }
    drawing = true;
    canvas.setPointerCapture(e.pointerId);
    last = pos(e);
    segment(last, last); // a dot for a simple tap
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    segment(last, p);
    last = p;
  });
  const stopDraw = () => { drawing = false; last = null; };
  canvas.addEventListener('pointerup', stopDraw);
  canvas.addEventListener('pointercancel', stopDraw);

  document.querySelectorAll('.swatch').forEach((b) => {
    b.addEventListener('click', () => {
      penColor = b.dataset.color;
      eraser = false;
      $('#eraserBtn').setAttribute('aria-pressed', 'false');
      document.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    });
  });
  $('#eraserBtn').addEventListener('click', () => {
    eraser = !eraser;
    $('#eraserBtn').setAttribute('aria-pressed', String(eraser));
  });
  $('#clearBtn').addEventListener('click', () => {
    if (!confirm('Clear the whiteboard for everyone?')) return;
    strokes = []; redrawBoard();
    wsSend({ type: 'clearBoard' });
  });

  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const slug = () => (roomInfo ? roomInfo.title : 'session').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'session';

  $('#saveBoardBtn').addEventListener('click', () => {
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const c = out.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, out.width, out.height);
    c.drawImage(canvas, 0, 0);
    out.toBlob((b) => b && download(b, 'board-' + slug() + '.png'), 'image/png');
  });

  // ---------- session summary ----------
  function downloadSummary() {
    const L = [];
    const when = new Date(startedAt || Date.now());
    L.push((roomInfo ? roomInfo.title : 'Tutoring session') + (roomInfo ? ' (' + roomInfo.topic + ')' : ''));
    L.push('Date: ' + when.toLocaleDateString() + ' ' + fmtTime(when.getTime()));
    if (startedAt) L.push('Length: ' + Math.max(1, Math.round((Date.now() - startedAt) / 60000)) + ' min');
    const names = rosterList.map((r) => r.name + (r.role === 'tutor' ? ' (tutor)' : ''));
    if (names.length) L.push('In the room at the end: ' + names.join(', '));
    L.push('', 'SESSION NOTES');
    if (notes.length) notes.forEach((n) => L.push('- ' + n.text + '  [' + n.by + ', ' + fmtTime(n.at) + ']')); else L.push('(none)');
    L.push('', 'CHAT');
    if (chatLog.length) chatLog.forEach((c) => L.push('[' + fmtTime(c.at) + '] ' + c.from + ': ' + c.text)); else L.push('(none)');
    download(new Blob([L.join('\n')], { type: 'text/plain;charset=utf-8' }), 'summary-' + slug() + '.txt');
  }
  $('#summaryLink').onclick = downloadSummary;

  // ---------- leaving ----------
  function showEnd(kind, title, text) {
    $('#lobbyOverlay').hidden = true;
    $('#endOverlay').hidden = false;
    $('#endIco').innerHTML = icon(kind === 'error' ? 'shield' : 'check');
    $('#endTitle').textContent = title;
    $('#endText').textContent = text;
    const box = $('#endActions');
    box.innerHTML = '';
    const add = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; box.appendChild(b); };
    if (kind === 'left') add('Rejoin session', 'primary', () => location.reload());
    if (kind === 'left' || kind === 'ended') add('Download session summary', '', downloadSummary);
    add('Back to home', kind === 'left' ? '' : 'primary', () => { location.href = '/'; });
  }

  async function leave(reason, message) {
    if (leaving) return;
    leaving = true;
    clearInterval(timerId); clearInterval(volumeId);
    try { ws && ws.close(); } catch { /* ignore */ }
    [micTrack, camTrack, screenTrack].forEach((t) => { if (t) { try { t.stop(); t.close(); } catch { /* ignore */ } } });
    try { client && (await client.leave()); } catch { /* ignore */ }
    if (reason === 'ended') showEnd('ended', 'Session ended', 'The tutor ended this session. Great work! You can download the notes and chat from today.');
    else if (reason === 'left') showEnd('left', 'You left the session', 'You can rejoin while the session is still running.');
    else showEnd('error', 'Could not stay in the session', message || 'Something went wrong.');
  }

  window.addEventListener('beforeunload', () => { try { client && client.leave(); } catch { /* ignore */ } });

  // ---------- go ----------
  try {
    if (AgoraRTC.checkSystemRequirements && !AgoraRTC.checkSystemRequirements()) {
      toast('Your browser may not support video calls. Try the latest Chrome or Edge.');
    }
    AgoraRTC.setLogLevel(3); // warnings and errors only
  } catch { /* ignore */ }
  setSync(false);
  init();
})();
