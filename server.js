// TutorCall server: serves the site, issues Agora tokens, and relays
// chat / whiteboard / raise-hand / notes between people in the same room.
require('dotenv').config();
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const { RtcTokenBuilder, RtcRole } = require('agora-token');

const APP_ID = process.env.AGORA_APP_ID;
const APP_CERT = process.env.AGORA_APP_CERTIFICATE;
const PORT = Number(process.env.PORT || 3000);
const MAX_PARTICIPANTS = Number(process.env.MAX_PARTICIPANTS || 6);
const TOKEN_TTL = Number(process.env.TOKEN_TTL || 3600);

if (!APP_ID || !APP_CERT) {
  console.error('Missing AGORA_APP_ID or AGORA_APP_CERTIFICATE in .env');
  process.exit(1);
}

// Signs (room, uid) pairs so a browser cannot claim somebody else's uid.
const SECRET = crypto.randomBytes(24);
const sign = (roomId, uid) =>
  crypto.createHmac('sha256', SECRET).update(`${roomId}:${uid}`).digest('hex').slice(0, 24);
const validSig = (roomId, uid, sig) => {
  if (typeof sig !== 'string' || sig.length !== 24) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(roomId, uid)));
};

const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Serve the Agora Web SDK from node_modules so no CDN is needed.
// (The package's "exports" map hides subpaths, so resolve its main entry and use the sibling file.)
const AGORA_SDK = path.join(path.dirname(require.resolve('agora-rtc-sdk-ng')), 'AgoraRTC_N-production.js');
app.get('/vendor/agora-rtc.js', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(AGORA_SDK);
});

// Simple per-IP limit. Generous, because mobile users often share one IP.
app.set('trust proxy', 1); // Render sits behind one proxy
const hits = new Map();
setInterval(() => hits.clear(), 60 * 1000).unref();
const rateLimit = (max) => (req, res, next) => {
  const key = `${req.path}|${req.ip}`;
  hits.set(key, (hits.get(key) || 0) + 1);
  if (hits.get(key) > max) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  next();
};

app.get('/healthz', (_req, res) => res.json({ ok: true }));

// ---- Rooms (in memory; fine for a single small server) ----
const rooms = new Map();

const cleanText = (v, max) => String(v ?? '').trim().slice(0, max);
const newRoomId = () => crypto.randomBytes(4).toString('hex'); // e.g. a3f9c01d
const limitOf = (room) => (room.mode === 'one' ? 2 : MAX_PARTICIPANTS);

// Seats are taken by connected people and by tokens issued in the last 60s.
// One seat is kept free for the tutor until the tutor arrives.
const SEAT_HOLD_MS = 60 * 1000;
function isFull(room, isHost, uid) {
  const taken = new Map();
  for (const [id, s] of room.holds) {
    if (s.until < Date.now()) room.holds.delete(id);
    else taken.set(id, s.isHost);
  }
  for (const [id, c] of room.clients) taken.set(id, c.role === 'tutor');
  taken.delete(uid);
  const hostIn = [...taken.values()].includes(true);
  return taken.size >= limitOf(room) - (!isHost && !hostIn ? 1 : 0);
}

function publicRoom(room) {
  return {
    id: room.id,
    title: room.title,
    topic: room.topic,
    mode: room.mode,
    max: limitOf(room),
    count: room.clients.size
  };
}

// Create a room. The creator gets a hostKey so they (and only they) are the tutor.
app.post('/api/rooms', rateLimit(10), (req, res) => {
  const title = cleanText(req.body?.title, 60) || 'Tutoring Session';
  const topic = cleanText(req.body?.topic, 80) || 'General';
  const mode = req.body?.mode === 'group' ? 'group' : 'one';
  const room = {
    id: newRoomId(),
    title,
    topic,
    mode,
    hostKey: crypto.randomBytes(12).toString('hex'),
    createdAt: Date.now(),
    lastActive: Date.now(),
    ended: false,
    clients: new Map(),
    holds: new Map(),
    board: [], // drawing segments, so late joiners see the board
    notes: [],
    chat: []
  };
  rooms.set(room.id, room);
  res.json({ room: publicRoom(room), hostKey: room.hostKey });
});

app.get('/api/rooms/:id', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Room not found. Check the link or ask your tutor for a new one.' });
  if (room.ended) return res.status(410).json({ error: 'This session has ended.' });
  res.json({ room: publicRoom(room) });
});

// Issue a short-lived Agora token. The certificate never leaves the server.
// First call: no uid -> server picks one. Renewal: send uid + sig to keep the same uid.
app.post('/api/token', rateLimit(30), (req, res) => {
  const roomId = cleanText(req.body?.roomId, 32);
  const room = rooms.get(roomId);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (room.ended) return res.status(410).json({ error: 'This session has ended.' });

  let uid = Number(req.body?.uid);
  const renewing = Number.isInteger(uid) && validSig(roomId, uid, req.body?.sig);
  if (!renewing) uid = crypto.randomInt(1000, 2 ** 31 - 1);
  const isHost = req.body?.hostKey === room.hostKey;
  if (isFull(room, isHost, uid)) return res.status(409).json({ error: 'This room is full.' });
  if (!room.clients.has(uid)) room.holds.set(uid, { isHost, until: Date.now() + SEAT_HOLD_MS });

  const expire = Math.floor(Date.now() / 1000) + TOKEN_TTL;
  const token = RtcTokenBuilder.buildTokenWithUid(
    APP_ID, APP_CERT, roomId, uid, RtcRole.PUBLISHER, expire, expire
  );
  res.json({ appId: APP_ID, channel: roomId, uid, sig: sign(roomId, uid), token, ttl: TOKEN_TTL });
});

// ---- Realtime relay ----
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (room, msg, exceptUid) => {
  for (const [uid, c] of room.clients) if (uid !== exceptUid) send(c.ws, msg);
};
const roster = (room) =>
  [...room.clients.values()].map((c) => ({ uid: c.uid, name: c.name, role: c.role, hand: c.hand, screen: !!c.screen }));

wss.on('connection', (ws) => {
  let room = null;
  let me = null;

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {}); // a bad frame must not crash the server

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'join') {
      const r = rooms.get(cleanText(msg.roomId, 32));
      const uid = Number(msg.uid);
      if (!r || r.ended) return send(ws, { type: 'error', error: 'Room not found or ended.', fatal: true });
      if (!Number.isInteger(uid) || !validSig(r.id, uid, msg.sig)) {
        return send(ws, { type: 'error', error: 'Invalid session. Please rejoin from the link.' });
      }
      const existing = r.clients.get(uid);
      if (!existing && isFull(r, msg.hostKey === r.hostKey, uid)) {
        return send(ws, { type: 'error', error: 'This room is full.', fatal: true });
      }
      if (existing) { try { existing.ws.close(); } catch {} } // reconnect replaces old socket

      room = r;
      const isHost = msg.hostKey && msg.hostKey === room.hostKey;
      me = {
        uid, ws, hand: false,
        name: cleanText(msg.name, 40) || (isHost ? 'Tutor' : 'Student'),
        role: isHost ? 'tutor' : 'student'
      };
      room.clients.set(uid, me);
      room.holds.delete(uid);
      room.lastActive = Date.now();
      send(ws, {
        type: 'welcome', me: { uid, name: me.name, role: me.role },
        room: publicRoom(room), roster: roster(room),
        board: room.board, notes: room.notes, chat: room.chat.slice(-100)
      });
      broadcast(room, { type: 'roster', roster: roster(room), joined: me.name }, uid);
      return;
    }

    if (!room || !me) return;
    room.lastActive = Date.now();

    switch (msg.type) {
      case 'chat': {
        const text = cleanText(msg.text, 500);
        if (!text) return;
        const out = { type: 'chat', from: me.name, uid: me.uid, role: me.role, text, at: Date.now() };
        room.chat.push(out);
        if (room.chat.length > 200) room.chat.shift();
        broadcast(room, out);
        send(ws, out);
        break;
      }
      case 'hand': {
        me.hand = !!msg.up;
        const out = { type: 'roster', roster: roster(room) };
        broadcast(room, out); send(ws, out);
        break;
      }
      case 'lowerHand': { // tutor only
        if (me.role !== 'tutor') return;
        const target = room.clients.get(Number(msg.uid));
        if (!target) return;
        target.hand = false;
        send(target.ws, { type: 'lowerHand' });
        const out = { type: 'roster', roster: roster(room) };
        broadcast(room, out); send(ws, out);
        break;
      }
      case 'screen': {
        me.screen = !!msg.on;
        const out = { type: 'roster', roster: roster(room) };
        broadcast(room, out); send(ws, out);
        break;
      }
      case 'stroke': { // one drawing segment in 0..1 coordinates
        const s = msg.stroke || {};
        const num = (n) => Math.max(0, Math.min(1, Number(n) || 0));
        const stroke = {
          x0: num(s.x0), y0: num(s.y0), x1: num(s.x1), y1: num(s.y1),
          color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#0f3d2e',
          size: Math.max(1, Math.min(40, Number(s.size) || 3)),
          erase: !!s.erase
        };
        if (room.board.length < 30000) room.board.push(stroke);
        broadcast(room, { type: 'stroke', stroke }, me.uid);
        break;
      }
      case 'clearBoard': {
        if (me.role !== 'tutor') return; // only the tutor can wipe the board
        room.board = [];
        broadcast(room, { type: 'clearBoard' }, me.uid);
        break;
      }
      case 'note': {
        const text = cleanText(msg.text, 300);
        if (!text || room.notes.length >= 200) return;
        const note = { by: me.name, text, at: Date.now() };
        room.notes.push(note);
        const out = { type: 'note', note };
        broadcast(room, out); send(ws, out);
        break;
      }
      case 'endRoom': {
        if (me.role !== 'tutor') return;
        room.ended = true;
        broadcast(room, { type: 'ended' });
        send(ws, { type: 'ended' });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (!room || !me) return;
    // Ignore if this socket was already replaced by a reconnect.
    if (room.clients.get(me.uid) !== me) return;
    room.clients.delete(me.uid);
    room.lastActive = Date.now();
    broadcast(room, { type: 'roster', roster: roster(room), left: me.name });
  });
});

// Drop connections that stopped answering (e.g. a phone that lost signal).
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30 * 1000).unref();

// Remove rooms that have been empty for 30+ minutes.
setInterval(() => {
  const now = Date.now();
  for (const [id, r] of rooms) {
    if (r.clients.size === 0 && now - r.lastActive > 30 * 60 * 1000) rooms.delete(id);
  }
}, 5 * 60 * 1000).unref();

server.listen(PORT, () => console.log(`TutorCall running on http://localhost:${PORT}`));
