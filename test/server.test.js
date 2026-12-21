const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const KEY = '0123456789abcdef0123456789abcdef';
let server;

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), AGORA_APP_ID: KEY, AGORA_APP_CERTIFICATE: KEY }
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not start');
});
after(() => server.kill());

const post = async (url, body) => {
  const res = await fetch(BASE + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() };
};

test('keeps maths symbols in titles', async () => {
  const { data } = await post('/api/rooms', { title: 'x < 5' });
  assert.strictEqual(data.room.title, 'x < 5');
});

test('keeps a seat for the tutor in a 1-on-1 room', async () => {
  const { data } = await post('/api/rooms', { mode: 'one' });
  const roomId = data.room.id;
  assert.strictEqual((await post('/api/token', { roomId })).status, 200);
  assert.strictEqual((await post('/api/token', { roomId })).status, 409);
  assert.strictEqual((await post('/api/token', { roomId, hostKey: data.hostKey })).status, 200);
});
