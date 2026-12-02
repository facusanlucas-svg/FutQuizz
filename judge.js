// Prueba del reclamo con árbitro. Correr el server con JUDGE_MOCK=1.
// El árbitro de prueba toma como correcta la respuesta escrita como "ok:..." en la pregunta.
const WebSocket = require('ws');
const assert = require('assert');
const URL = (process.env.URL || 'http://localhost:3000').replace('http', 'ws') + '/ws';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  const ws = new WebSocket(URL);
  const c = { name, state: null };
  ws.on('open', () => ws.send(JSON.stringify({ e: 'hello', d: { token: name + '-j', name } })));
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.e === 'state') c.state = m.d; });
  c.emit = (e, d) => ws.send(JSON.stringify({ e, d }));
  return c;
}
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await wait(30); }
  throw new Error('timeout');
}

(async () => {
  const A = client('Ana'), B = client('Beto');
  await wait(300);
  A.emit('room:create', { category: 'barca', lives: 5, challenges: 10 });
  await until(() => A.state?.phase === 'waiting');
  B.emit('room:join', { code: A.state.code });
  await until(() => A.state?.phase === 'choose');
  assert.strictEqual(A.state.judgeEnabled, true);

  const lives = () => A.state.players.map((p) => p.lives);
  async function caso(titulo, q, ok, given, esperado) {
    await until(() => A.state.phase === 'choose' && B.state.phase === 'choose', 15000);
    const [asker, rival] = A.state.turn === A.state.me ? [A, B] : [B, A];
    const iA = asker.state.me, iR = rival.state.me;
    const before = lives();
    asker.emit('game:choose', { mode: 'challenge' });
    await until(() => asker.state.phase === 'writing');
    asker.emit('challenge:submit', { q, ok, bad: [] });
    await until(() => rival.state.phase === 'challenge-answer');
    rival.emit('challenge:answer', { value: given });
    await until(() => rival.state.phase === 'challenge-review');
    rival.emit('challenge:dispute');
    await until(() => A.state.phase === 'challenge-result' || A.state.phase === 'over');
    const after = lives();
    const res = A.state.challenge.resolution;
    assert.strictEqual(res, esperado, `${titulo}: resolución ${res}`);
    const lostAsker = before[iA] - after[iA], lostRival = before[iR] - after[iR];
    assert.ok(A.state.challenge.reason, 'falta el motivo');
    console.log(`   motivo: ${A.state.challenge.reason} | pierde: ${A.state.challenge.penalty?.who ?? 'nadie'}`);
    console.log(`${titulo}: ${res} · pierde vida → preguntó: ${lostAsker}, reclamó: ${lostRival} · veredicto: ${A.state.challenge.verdict?.respuestaCorrecta}`);
    return { lostAsker, lostRival, asker };
  }

  let r = await caso('Reclamo injusto', '¿Quién fue el goleador del 78? ok:Kempes', 'Kempes', 'Luque', 'bad-claim');
  assert.deepStrictEqual([r.lostAsker, r.lostRival], [0, 1]);

  r = await caso('Respuesta del que preguntó mal', '¿Quién fue el goleador del 78? ok:Kempes', 'Luque', 'Kempes', 'asker-wrong');
  assert.deepStrictEqual([r.lostAsker, r.lostRival], [1, 0]);
  assert.strictEqual(r.asker.state.players[r.asker.state.me].skipNext, true);

  r = await caso('No es de fútbol', '¿Capital de Francia? noesfutbol ok:París', 'París', 'Roma', 'invalid');
  assert.deepStrictEqual([r.lostAsker, r.lostRival], [1, 0]);

  r = await caso('Más de una respuesta', '¿Un delantero argentino? varias ok:Messi', 'Messi', 'Agüero', 'invalid');
  assert.deepStrictEqual([r.lostAsker, r.lostRival], [1, 0]);

  console.log('\nÁRBITRO OK');
  process.exit(0);
})().catch((e) => { console.error('FALLÓ:', e.message); process.exit(1); });
