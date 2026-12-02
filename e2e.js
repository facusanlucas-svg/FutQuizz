// Prueba de punta a punta: dos clientes juegan una partida online.
const WebSocket = require('ws');
function io(url) {
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws');
  const h = {};
  ws.on('open', () => h.connect && h.connect());
  ws.on('message', (raw) => { const m = JSON.parse(raw); h[m.e] && h[m.e](m.d); });
  return { on: (e, f) => (h[e] = f), emit: (e, d) => ws.send(JSON.stringify({ e, d })) };
}
const assert = require('assert');
const URL = process.env.URL || 'http://localhost:3000';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function client(name) {
  const s = io(URL);
  const c = { s, name, state: null, toasts: [] };
  s.on('connect', () => s.emit('hello', { token: name + '-tok', name }));
  s.on('state', (st) => (c.state = st));
  s.on('toast', (t) => c.toasts.push(t));
  return c;
}
async function until(fn, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await wait(30); }
  throw new Error('timeout esperando condición');
}

(async () => {
  const A = client('Ana'), B = client('Beto');
  await wait(300);
  A.s.emit('room:create', { category: 'barca', lives: 3, challenges: 2 });
  await until(() => A.state?.phase === 'waiting');
  const code = A.state.code;
  console.log('sala', code);
  B.s.emit('room:join', { code });
  await until(() => A.state?.phase === 'choose' && B.state?.phase === 'choose');
  const byTurn = () => (A.state.turn === A.state.me ? [A, B] : [B, A]);

  // 1) pregunta del banco, respuesta mal a propósito
  let [cur, opp] = byTurn();
  console.log('arranca', cur.name);
  cur.s.emit('game:choose', { mode: 'bank' });
  await until(() => cur.state.phase === 'bank');
  assert.strictEqual(cur.state.bank.answer, null, 'no debería ver la respuesta antes');
  // la erramos: elegimos cualquiera y vemos el resultado
  cur.s.emit('game:answer', { index: 0 });
  await until(() => cur.state.phase === 'bank-result' || cur.state.phase === 'over');
  const hit = cur.state.bank.picked === cur.state.bank.answer;
  console.log('banco:', hit ? 'acertó' : 'erró', '- vidas', cur.state.players.map((p) => p.lives));

  // 2) turno del otro: desafío con respuesta libre, el rival acierta con typo
  await until(() => cur.state.phase === 'choose' && cur.state.turn !== byTurn()[0].state.me || opp.state.phase === 'choose');
  [cur, opp] = byTurn();
  cur.s.emit('game:choose', { mode: 'challenge' });
  await until(() => cur.state.phase === 'writing');
  cur.s.emit('challenge:submit', { q: '¿Quién hizo el gol de Argentina en la final de la Copa América 2024?', ok: 'Lautaro Martínez', bad: ['', '', ''] });
  await until(() => opp.state.phase === 'challenge-answer');
  assert.strictEqual(opp.state.challenge.ok, null, 'el que responde no ve la respuesta');
  opp.s.emit('challenge:answer', { value: 'lautaro martinez' });
  await until(() => opp.state.phase === 'challenge-result');
  assert.strictEqual(opp.state.challenge.resolution, 'correct');
  console.log('desafío libre con acentos distintos: OK');

  // 3) reclamo sin árbitro configurado: se anula solo, nadie decide ni pierde vida
  await until(() => byTurn()[0] === opp && opp.state.phase === 'choose');
  [cur, opp] = byTurn();
  const livesBefore = A.state.players.map((p) => p.lives).join();
  cur.s.emit('game:choose', { mode: 'challenge' });
  await until(() => cur.state.phase === 'writing');
  cur.s.emit('challenge:submit', { q: '¿Cuántos Mundiales tiene Argentina?', ok: '2', bad: ['3', '4', '1'] });
  await until(() => opp.state.phase === 'challenge-answer');
  opp.s.emit('challenge:answer', { value: opp.state.challenge.options.indexOf('3') });
  await until(() => opp.state.phase === 'challenge-review');
  opp.s.emit('challenge:dispute');
  await until(() => cur.state.phase === 'challenge-result');
  assert.strictEqual(cur.state.challenge.resolution, 'annulled');
  assert.strictEqual(A.state.players.map((p) => p.lives).join(), livesBefore);
  console.log('reclamo sin árbitro: se anula solo:', cur.state.challenge.reason);

  // 4) a muerte: el que tiene el turno juega banco y erra a propósito hasta perder
  let guard = 0;
  while (A.state.phase !== 'over' && guard++ < 40) {
    await until(() => ['choose', 'bank', 'over'].includes(A.state.phase), 15000);
    if (A.state.phase === 'over') break;
    [cur] = byTurn();
    if (cur.state.phase === 'choose') cur.s.emit('game:choose', { mode: 'bank' });
    await until(() => cur.state.phase === 'bank' || cur.state.phase === 'over', 8000);
    if (cur.state.phase === 'over') break;
    // buscar una opción incorrecta: no la sabemos, así que mandamos -> esperamos y repetimos
    cur.s.emit('game:answer', { index: 0 });
    await until(() => cur.state.phase !== 'bank', 8000);
    await until(() => ['choose', 'bank', 'over'].includes(A.state.phase), 8000);
  }
  assert.strictEqual(A.state.phase, 'over');
  console.log('ganador:', A.state.players[A.state.winner].name, 'vidas', A.state.players.map((p) => p.lives));

  // revancha
  A.s.emit('game:rematch'); B.s.emit('game:rematch');
  await until(() => A.state.phase === 'choose');
  assert.deepStrictEqual(A.state.players.map((p) => p.lives), [3, 3]);
  console.log('revancha: OK');

  // matchmaking
  A.s.emit('room:leave'); await wait(100);
  const C = client('Caro'), D = client('Dani');
  await wait(300);
  C.s.emit('queue:join', { category: 'mix' });
  D.s.emit('queue:join', { category: 'madrid' });
  await until(() => C.state?.phase === 'choose' && D.state?.phase === 'choose');
  assert.strictEqual(C.state.category, 'madrid');
  console.log('matchmaking: OK');

  console.log('\nTODO OK');
  process.exit(0);
})().catch((e) => { console.error('FALLÓ:', e.message); process.exit(1); });
