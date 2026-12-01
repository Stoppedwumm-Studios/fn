'use strict';

const http = require('node:http');
const { execFile } = require('node:child_process');
const { randomBytes, randomInt } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
const rooms = new Map();
const relays = ['North', 'East', 'South', 'West'];
const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roundDuration = 30_000;
const maxRelays = 6;
const maxFaults = 3;
const idleLimit = 15 * 60_000;
const connectedWindow = 8_000;
const maxRooms = 128;

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/client.js', ['client.js', 'text/javascript; charset=utf-8']]
].map(([route, [file, type]]) => [
  route, { type, body: readFileSync(join(__dirname, 'public', file)) }
]));

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function newRound(room, now) {
  const first = randomInt(relays.length);
  const second = (first + randomInt(1, relays.length)) % relays.length;
  room.round += 1;
  room.sequence = [relays[first], relays[second]];
  room.deadline = now + roundDuration;
}

function finishRound(room, outcome, now) {
  room.outcome = outcome;
  if (outcome === 'Signal relayed') room.relaysSent += 1;
  else room.faults += 1;

  if (room.relaysSent === maxRelays || room.faults === maxFaults) {
    room.phase = room.relaysSent === maxRelays ? 'won' : 'lost';
    room.deadline = 0;
    return;
  }
  newRound(room, now);
}

function advance(room, now) {
  while (room.phase === 'playing' && now >= room.deadline) {
    finishRound(room, 'Signal timed out', room.deadline);
  }
}

function newPlayer(now) {
  return { token: randomBytes(32).toString('hex'), lastSeen: now };
}

function createRoom(now) {
  if (rooms.size >= maxRooms) throw new RequestError(503, 'All rooms are occupied. Try again shortly.');
  let code;
  do {
    code = Array.from({ length: 6 }, () => codeAlphabet[randomInt(codeAlphabet.length)]).join('');
  } while (rooms.has(code));

  const room = { code, wire: newPlayer(now), scope: null, updated: now, phase: 'lobby' };
  rooms.set(code, room);
  return room;
}

function view(room, role, now) {
  const other = role === 'wire' ? room.scope : room.wire;
  return {
    code: room.code,
    role,
    phase: room.phase,
    partnerConnected: Boolean(other && now - other.lastSeen < connectedWindow),
    round: room.round,
    remainingMs: Math.max(0, (room.deadline ?? 0) - now),
    relaysSent: room.relaysSent,
    faults: room.faults,
    maxRelays,
    maxFaults,
    outcome: room.outcome,
    sequence: role === 'scope' && room.phase === 'playing' ? room.sequence : undefined
  };
}

function handleAction(action, data, now) {
  if (action === 'create') {
    const room = createRoom(now);
    return { token: room.wire.token, state: view(room, 'wire', now) };
  }

  const room = rooms.get(String(data.code ?? '').trim().toUpperCase());
  if (!room || now - room.updated >= idleLimit) throw new RequestError(404, 'Room expired or does not exist.');

  if (action === 'join') {
    if (room.scope) throw new RequestError(409, 'This room already has two players.');
    room.scope = newPlayer(now);
    room.updated = now;
    return { token: room.scope.token, state: view(room, 'scope', now) };
  }

  const role = data.token === room.wire.token ? 'wire' : 'scope';
  const player = room[role];
  if (!player || player.token !== data.token) throw new RequestError(403, 'Your room session is invalid.');

  if (action === 'leave') {
    if (role === 'wire') rooms.delete(room.code);
    else Object.assign(room, {
      scope: null, phase: 'lobby', round: 0, deadline: 0, relaysSent: 0, faults: 0, outcome: '', updated: now
    });
    return { left: true };
  }

  player.lastSeen = now;
  room.updated = now;
  advance(room, now);

  if (action === 'start') {
    const startable = room.phase === 'lobby' || room.phase === 'won' || room.phase === 'lost';
    if (role !== 'wire' || !startable || !view(room, role, now).partnerConnected) {
      throw new RequestError(409, 'Both players must be connected and the host must start.');
    }
    Object.assign(room, { phase: 'playing', round: 0, relaysSent: 0, faults: 0, outcome: '' });
    newRound(room, now);
  }

  if (action === 'send') {
    if (role !== 'wire') throw new RequestError(403, 'Only the relay operator can transmit.');
    if (room.phase !== 'playing' || data.round !== room.round) return { state: view(room, role, now) };
    const { sequence } = data;
    if (!Array.isArray(sequence) || sequence.length !== 2 ||
        sequence[0] === sequence[1] || !sequence.every(relay => relays.includes(relay))) {
      throw new RequestError(400, 'Select two different relays.');
    }
    const correct = sequence.every((relay, index) => relay === room.sequence[index]);
    finishRound(room, correct ? 'Signal relayed' : 'Incorrect relay order', now);
  }

  return { state: view(room, role, now) };
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Use application/json.');
  }
  if (Number(request.headers['content-length']) > 1024) throw new RequestError(413, 'Request is too large.');

  let length = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length <= 1024) chunks.push(chunk);
    else tooLarge = true;
  }
  if (tooLarge) throw new RequestError(413, 'Request is too large.');

  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new RequestError(400, 'Invalid JSON object.');
  }
}

function reply(response, status, data, type = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  const path = request.url?.split('?')[0];
  try {
    if (request.method === 'GET') {
      if (path === '/healthz') return reply(response, 200, { ok: true });
      const asset = assets.get(path);
      if (asset) return reply(response, 200, asset.body, asset.type);
    }
    if (request.method === 'POST' && /^\/api\/(create|join|state|start|send|leave)$/.test(path)) {
      if (request.headers['sec-fetch-site'] === 'cross-site') throw new RequestError(403, 'Cross-site requests are blocked.');
      const data = await readJson(request);
      return reply(response, 200, handleAction(path.slice(5), data, Date.now()));
    }
    reply(response, 404, { error: 'Page not found.' });
  } catch (error) {
    if (!(error instanceof RequestError)) console.error(error);
    if (!response.destroyed) reply(response, error.status ?? 500, { error: error.status ? error.message : 'Server error.' });
  }
});
server.maxConnections = 512;
server.setTimeout(15_000, socket => socket.destroy());

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updated >= idleLimit) rooms.delete(code);
    else advance(room, now);
  }
}, 1_000).unref();

process.on('SIGTERM', () => server.close());
server.listen(port, host, () => {
  console.log('Dead Frequency listening on', server.address());
  if (process.env.NOTIFY_SOCKET) {
    execFile('/usr/bin/systemd-notify', ['--ready'], { timeout: 5000 }, error => {
      if (!error) return;
      console.error('Could not notify systemd of startup:', error.message);
      process.exitCode = 1;
      server.close();
    });
  }
});
