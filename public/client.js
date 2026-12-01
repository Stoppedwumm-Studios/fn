'use strict';

const $ = id => document.getElementById(id);
const storageKey = 'dead-frequency-room';
let session;
let game;
let order = [];
let busy = false;
let countdownEnd = 0;
let polling = false;
let mutation = 0;

try {
  session = JSON.parse(sessionStorage.getItem(storageKey));
} catch {
  session = null;
}

function remember(value) {
  session = value;
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current tab can still play when browser storage is disabled.
  }
}

function updateText(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function draw() {
  $('entry').hidden = Boolean(session);
  $('room').hidden = !game;
  $('create').disabled = busy;
  $('leave').disabled = busy;
  $('join').querySelector('button').disabled = busy;
  if (!game) return;

  const operator = game.role === 'wire';
  const playing = game.phase === 'playing';
  const lobby = game.phase === 'lobby';
  updateText('room-code', game.code);
  updateText('role', operator ? 'Relay operator' : 'Signal reader');
  updateText('partner', game.partnerConnected ? 'Partner connected' : 'Waiting for partner');
  updateText('briefing', operator
    ? 'Ask your partner for the relay order, then select and transmit it.'
    : 'Read the relay order to your partner before each signal expires.');
  $('start').hidden = !operator || playing;
  $('start').disabled = busy || !game.partnerConnected;
  updateText('start', lobby ? 'Start shift' : 'Play again');
  $('shift').hidden = lobby;
  $('clock-label').hidden = !playing;
  $('sequence').hidden = operator || !playing;
  $('console').hidden = !operator || !playing;
  if (!lobby) {
    updateText('score', game.relaysSent + '/' + game.maxRelays);
    updateText('faults', game.faults + '/' + game.maxFaults);
  }
  const title = { won: 'Emergency broadcast received.', lost: 'The grid has gone silent.' };
  const lastResult = game.outcome ? game.outcome + '. ' : '';
  updateText('status', playing ? lastResult + 'Signal ' + game.round : title[game.phase] ?? '');
  updateText('sequence', game.sequence?.join(' → ') ?? '');
  updateText('selection', order.join(' → ') || '—');
  $('send').disabled = busy || order.length !== 2;
  $('clear').disabled = busy || !order.length;
  for (const button of $('relays').querySelectorAll('button')) {
    const selected = order.includes(button.dataset.relay);
    button.setAttribute('aria-pressed', String(selected));
    button.disabled = busy || (order.length === 2 && !selected);
  }
  tick();
}

function tick() {
  if (game?.phase === 'playing') {
    updateText('clock', Math.max(0, Math.ceil((countdownEnd - performance.now()) / 1000)) + ' s');
  }
}

async function act(action, data = {}) {
  const isPoll = action === 'state';
  if (busy || (isPoll && polling)) return;
  if (isPoll) polling = true;
  else {
    mutation += 1;
    busy = true;
    draw();
  }
  const revision = mutation;
  const previousSession = session;
  const started = performance.now();

  try {
    const response = await fetch('/api/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...session, ...data }),
      signal: AbortSignal.timeout(5000)
    });
    const result = await response.json();
    if (session !== previousSession || revision !== mutation) return;
    if (!response.ok) {
      if (['state', 'leave'].includes(action) && [403, 404].includes(response.status)) {
        remember(null);
        game = null;
      }
      throw new Error(result.error);
    }

    if (result.left) {
      remember(null);
      game = null;
      order = [];
      updateText('notice', '');
      return;
    }
    if (result.token) remember({ code: result.state.code, token: result.token });
    if (game?.round !== result.state.round || game?.phase !== result.state.phase) order = [];
    game = result.state;
    countdownEnd = started + game.remainingMs;
    if (action !== 'state' || $('notice').dataset.kind === 'network') {
      updateText('notice', '');
      delete $('notice').dataset.kind;
    }
  } catch (error) {
    if (revision !== mutation) return;
    const network = error instanceof TypeError || error.name === 'TimeoutError';
    $('notice').dataset.kind = network ? 'network' : 'error';
    updateText('notice', network ? 'Connection interrupted. Check your connection and try again.' : error.message);
  } finally {
    if (isPoll) polling = false;
    else busy = false;
    draw();
  }
}

$('create').addEventListener('click', () => act('create'));
$('join').addEventListener('submit', event => {
  event.preventDefault();
  act('join', { code: $('code').value });
});
$('start').addEventListener('click', () => act('start'));
$('leave').addEventListener('click', () => act('leave'));
$('relays').addEventListener('click', event => {
  const relay = event.target.dataset.relay;
  if (!relay || busy) return;
  if (order.includes(relay)) order = order.filter(value => value !== relay);
  else if (order.length < 2) order.push(relay);
  draw();
});
$('clear').addEventListener('click', () => {
  order = [];
  draw();
});
$('send').addEventListener('click', () => act('send', { sequence: order, round: game.round }));

const poll = () => { if (session) act('state'); };
setInterval(poll, 750);
setInterval(tick, 150);
draw();
poll();
