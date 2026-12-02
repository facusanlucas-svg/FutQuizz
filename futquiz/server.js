const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const BUILTIN = require('./public/quizzes');

const PORT = process.env.PORT || 3000;
const CUSTOM_FILE = path.join(__dirname, 'data', 'custom-quizzes.json');

// ---------- utilidades ----------
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const rid = (n = 8) => Math.random().toString(36).slice(2, 2 + n);
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9ñ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// Respuesta libre: acepta errores de tipeo chicos, sin tildes/mayúsculas,
// el apellido solo ("Messi" para "Lionel Messi") y alternativas separadas por "/".
function freeTextMatches(given, expected) {
  const g = norm(given);
  if (!g) return false;
  return expected.split('/').some((alt) => {
    const e = norm(alt);
    if (!e) return false;
    if (g === e) return true;
    const tol = e.length <= 4 ? 0 : e.length <= 8 ? 1 : 2;
    if (lev(g, e) <= tol) return true;
    const parts = e.split(' ');
    if (parts.length > 1 && g.length >= 4) {
      const last = parts[parts.length - 1];
      if (lev(g, last) <= (last.length <= 5 ? 0 : 1)) return true;
    }
    return false;
  });
}

// ---------- quizzes personalizados ----------
let customQuizzes = [];
try {
  customQuizzes = JSON.parse(fs.readFileSync(CUSTOM_FILE, 'utf8'));
} catch {
  customQuizzes = [];
}
const saveCustom = () => fs.writeFile(CUSTOM_FILE, JSON.stringify(customQuizzes, null, 2), () => {});

function getPool(categoryId) {
  if (categoryId === 'mix') return BUILTIN.flatMap((c) => c.questions);
  if (categoryId?.startsWith('custom:')) {
    const cq = customQuizzes.find((c) => c.id === categoryId.slice(7));
    return cq ? cq.questions : null;
  }
  const c = BUILTIN.find((c) => c.id === categoryId);
  return c ? c.questions : null;
}
function categoryName(categoryId) {
  if (categoryId === 'mix') return 'Mezcla';
  if (categoryId?.startsWith('custom:')) {
    const cq = customQuizzes.find((c) => c.id === categoryId.slice(7));
    return cq ? cq.name : 'Quiz personalizado';
  }
  return BUILTIN.find((c) => c.id === categoryId)?.name ?? categoryId;
}
function toPlayable(q) {
  const options = shuffle([q.ok, ...q.bad]);
  return { q: q.q, options, answer: options.indexOf(q.ok) };
}

// ---------- HTTP ----------
const app = express();
app.use(express.json({ limit: '200kb' }));
// permite usar la página abierta desde otro lado (ej. Live Server) contra este servidor
app.use('/api', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (req, res) => res.json({ judgeEnabled: JUDGE_ENABLED }));

app.get('/api/categories', (req, res) => {
  res.json({
    builtin: BUILTIN.map(({ id, name, emoji, desc, questions }) => ({ id, name, emoji, desc, count: questions.length })),
    custom: customQuizzes
      .slice()
      .reverse()
      .map(({ id, name, emoji, desc, author, questions }) => ({ id: 'custom:' + id, name, emoji, desc, author, count: questions.length })),
  });
});

app.get('/api/quiz/:id', (req, res) => {
  const pool = getPool(req.params.id);
  if (!pool) return res.status(404).json({ error: 'No existe ese quiz' });
  const n = Math.min(Number(req.query.n) || 10, pool.length);
  res.json({ name: categoryName(req.params.id), questions: shuffle(pool).slice(0, n).map(toPlayable) });
});

app.post('/api/custom', (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 50);
  const author = clean(b.author, 30) || 'Anónimo';
  const desc = clean(b.desc, 120);
  const emoji = clean(b.emoji, 8) || '⚽';
  if (!name) return res.status(400).json({ error: 'Ponele un nombre al quiz' });
  if (!Array.isArray(b.questions) || b.questions.length < 3)
    return res.status(400).json({ error: 'El quiz necesita al menos 3 preguntas' });
  if (b.questions.length > 50) return res.status(400).json({ error: 'Máximo 50 preguntas' });
  const questions = [];
  for (const [i, raw] of b.questions.entries()) {
    const q = clean(raw.q, 200);
    const ok = clean(raw.ok, 80);
    const bad = (Array.isArray(raw.bad) ? raw.bad : []).map((x) => clean(x, 80)).filter(Boolean).slice(0, 3);
    if (!q || !ok || bad.length < 3) return res.status(400).json({ error: `La pregunta ${i + 1} está incompleta` });
    const all = [ok, ...bad].map(norm);
    if (new Set(all).size !== 4) return res.status(400).json({ error: `La pregunta ${i + 1} tiene opciones repetidas` });
    questions.push({ q, ok, bad });
  }
  const quiz = { id: rid(6), name, author, desc, emoji, questions, createdAt: Date.now() };
  customQuizzes.push(quiz);
  saveCustom();
  res.json({ id: 'custom:' + quiz.id });
});

// ---------- partidas online ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Envoltorio chico sobre WebSocket nativo: mensajes JSON { e: evento, d: datos }
function wrapSocket(ws) {
  const handlers = {};
  const socket = {
    id: rid(10),
    on: (e, fn) => (handlers[e] = fn),
    emit: (e, d) => ws.readyState === 1 && ws.send(JSON.stringify({ e, d })),
    disconnect: () => ws.close(),
  };
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg && typeof msg.e === 'string' && msg.e !== 'disconnect' && handlers[msg.e]) handlers[msg.e](msg.d);
  });
  ws.on('close', () => handlers.disconnect && handlers.disconnect());
  // ping para detectar conexiones muertas
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  return socket;
}
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 20000);

const T = { choose: 15, bank: 20, write: 90, answer: 40, review: 25, dispute: 30, judging: 35, reveal: 3.5, verdict: 10, reconnect: 30 };

const rooms = new Map(); // code -> room
const tokenRoom = new Map(); // token -> code
const queue = []; // { token, name, socketId, category }
const sockets = new Map(); // token -> socket

const newCode = () => {
  let c;
  do c = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
  while (rooms.has(c));
  return c;
};

function makeRoom(category, settings) {
  const lives = [1, 3, 5].includes(settings?.lives) ? settings.lives : 3;
  const challenges = Math.max(0, Math.min(10, Number(settings?.challenges ?? 3)));
  const room = {
    code: newCode(),
    category,
    settings: { lives, challenges },
    players: [],
    turn: 0,
    phase: 'waiting',
    deadline: null,
    timer: null,
    bank: null, // { q, options, answer, picked }
    challenge: null, // { q, ok, options|null, given, correct, disputed }
    pool: [],
    log: [],
    winner: null,
    rematch: new Set(),
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, token, name) {
  room.players.push({
    token,
    name,
    lives: room.settings.lives,
    challengesLeft: room.settings.challenges,
    disputesLeft: 2,
    skipNext: false,
    connected: true,
    dcTimer: null,
  });
  tokenRoom.set(token, room.code);
}

const other = (i) => 1 - i;
const P = (room, i) => room.players[i];
const log = (room, text) => {
  room.log.push({ t: Date.now(), text });
  if (room.log.length > 40) room.log.shift();
};

function setPhase(room, phase, seconds, onTimeout) {
  clearTimeout(room.timer);
  room.phase = phase;
  room.deadline = seconds ? Date.now() + seconds * 1000 : null;
  room.timer = seconds ? setTimeout(onTimeout, seconds * 1000) : null;
  broadcast(room);
}

function nextQuestion(room) {
  if (!room.pool.length) room.pool = shuffle(getPool(room.category) || getPool('mix'));
  return toPlayable(room.pool.pop());
}

function loseLife(room, i, reason) {
  P(room, i).lives--;
  log(room, `${P(room, i).name} pierde una vida (${reason})`);
  if (P(room, i).lives <= 0) {
    room.winner = other(i);
    log(room, `🏆 Ganó ${P(room, other(i)).name}`);
    setPhase(room, 'over', 0);
    return true;
  }
  return false;
}

function startTurn(room) {
  if (room.phase === 'over') return;
  room.bank = null;
  room.challenge = null;
  const p = P(room, room.turn);
  if (p.challengesLeft > 0) {
    setPhase(room, 'choose', T.choose, () => startBank(room));
  } else {
    startBank(room);
  }
}

function endTurn(room) {
  room.turn = other(room.turn);
  if (P(room, room.turn).skipNext) {
    P(room, room.turn).skipNext = false;
    log(room, `${P(room, room.turn).name} pierde el turno`);
    room.turn = other(room.turn);
  }
  startTurn(room);
}

function startBank(room) {
  room.bank = { ...nextQuestion(room), picked: null };
  setPhase(room, 'bank', T.bank, () => answerBank(room, -1));
}

function answerBank(room, idx) {
  if (room.phase !== 'bank') return;
  room.bank.picked = idx;
  const i = room.turn;
  const ok = idx === room.bank.answer;
  if (ok) log(room, `${P(room, i).name} la acertó ✅`);
  const over = ok ? false : loseLife(room, i, idx === -1 ? 'se le acabó el tiempo' : 'respuesta incorrecta');
  if (over) return;
  setPhase(room, 'bank-result', T.reveal, () => endTurn(room));
}

function startWriting(room) {
  P(room, room.turn).challengesLeft--;
  setPhase(room, 'writing', T.write, () => {
    // no escribió a tiempo: devolvemos el desafío y juega una del banco
    P(room, room.turn).challengesLeft++;
    log(room, `${P(room, room.turn).name} no llegó a escribir el desafío`);
    startBank(room);
  });
}

function submitChallenge(room, data) {
  const q = clean(data?.q, 200);
  const ok = clean(data?.ok, 80);
  const bad = (Array.isArray(data?.bad) ? data.bad : []).map((x) => clean(x, 80)).filter(Boolean).slice(0, 3);
  if (!q || !ok) return 'Escribí la pregunta y la respuesta';
  if (bad.length && bad.length < 3) return 'Si usás opciones, poné las 3 incorrectas (o dejalas todas vacías para respuesta libre)';
  if (bad.length && new Set([ok, ...bad].map(norm)).size !== 4) return 'Hay opciones repetidas';
  const options = bad.length ? shuffle([ok, ...bad]) : null;
  room.challenge = { q, ok, options, given: null, correct: null, disputed: false, resolution: null };
  log(room, `${P(room, room.turn).name} le hace una pregunta a ${P(room, other(room.turn)).name} 🎯`);
  setPhase(room, 'challenge-answer', T.answer, () => answerChallenge(room, null));
  return null;
}

function answerChallenge(room, given) {
  if (room.phase !== 'challenge-answer') return;
  const c = room.challenge;
  const answerer = other(room.turn);
  if (given === null) {
    c.given = '(sin respuesta)';
    c.correct = false;
    c.resolution = 'timeout';
    if (loseLife(room, answerer, 'no respondió el desafío')) return;
    return setPhase(room, 'challenge-result', T.reveal, () => endTurn(room));
  }
  if (c.options) {
    const idx = Number(given);
    if (!(idx >= 0 && idx < c.options.length)) return;
    c.given = c.options[idx];
    c.correct = c.given === c.ok;
  } else {
    c.given = clean(given, 80);
    if (!c.given) return;
    c.correct = freeTextMatches(c.given, c.ok);
  }
  if (c.correct) {
    c.resolution = 'correct';
    log(room, `${P(room, answerer).name} sacó el desafío ✅`);
    return setPhase(room, 'challenge-result', T.reveal, () => endTurn(room));
  }
  // falló según la respuesta del que preguntó: puede aceptar o reclamar
  setPhase(room, 'challenge-review', T.review, () => acceptMiss(room));
}

function acceptMiss(room) {
  if (room.phase !== 'challenge-review') return;
  room.challenge.resolution = 'miss';
  if (loseLife(room, other(room.turn), 'falló el desafío')) return;
  setPhase(room, 'challenge-result', T.reveal, () => endTurn(room));
}

// ---------- árbitro con Google (Gemini + búsqueda de Google) ----------
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const JUDGE_MOCK = process.env.JUDGE_MOCK === '1'; // solo para tests
const JUDGE_ENABLED = !!GEMINI_KEY || JUDGE_MOCK;
const GEMINI_MODELS = [process.env.GEMINI_MODEL, 'gemini-2.5-flash', 'gemini-flash-latest'].filter(Boolean);

function judgePrompt(c) {
  return `Sos el árbitro de un juego de preguntas de fútbol entre dos personas. Un jugador escribió una pregunta con su respuesta, el rival respondió otra cosa y reclamó que la respuesta del que preguntó está mal.
Usá la búsqueda de Google para verificar los datos. No inventes.

Pregunta: ${c.q}
${c.options ? `Opciones que tenía el rival: ${c.options.join(' | ')}\n` : ''}Respuesta que puso el que preguntó: ${c.ok}
Respuesta del rival: ${c.given}

Decidí:
- esFutbol: true si la pregunta es sobre fútbol (jugadores, clubes, selecciones, torneos, historia, reglas, DTs, estadios, etc.).
- respuestaUnica: true si la pregunta tiene una sola respuesta correcta clara. false si es ambigua, opinable, está mal planteada o tiene varias respuestas válidas a la vez.
- respuestaCorrecta: la respuesta correcta según lo que encontraste (corta).
- preguntadorAcierta: true si la respuesta del que preguntó es correcta. Aceptá apodos, solo apellido, tildes o errores de tipeo chicos.
- rivalAcierta: true si la respuesta del rival también es correcta, con el mismo criterio.
- explicacion: una o dos oraciones en español rioplatense explicando la decisión.

Respondé SOLO con un objeto JSON, sin texto antes ni después, con estas claves: esFutbol, respuestaUnica, respuestaCorrecta, preguntadorAcierta, rivalAcierta, explicacion.`;
}

function mockJudge(c) {
  // árbitro falso para pruebas: "noesfutbol" o "varias" en la pregunta fuerzan esos casos;
  // la respuesta correcta es la que empieza con "ok:" si aparece en la pregunta, si no la del que preguntó.
  const m = c.q.match(/ok:([^?]+)/);
  const real = m ? m[1].trim() : c.ok;
  return {
    esFutbol: !/noesfutbol/i.test(c.q),
    respuestaUnica: !/varias/i.test(c.q),
    respuestaCorrecta: real,
    preguntadorAcierta: freeTextMatches(c.ok, real),
    rivalAcierta: freeTextMatches(c.given, real),
    explicacion: 'Veredicto de prueba.',
    fuentes: [{ title: 'Fuente de prueba', uri: 'https://example.com' }],
  };
}

async function askGemini(c) {
  if (JUDGE_MOCK) return mockJudge(c);
  let lastErr;
  for (const model of GEMINI_MODELS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), (T.judging - 5) * 1000);
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: judgePrompt(c) }] }],
          tools: [{ google_search: {} }],
        }),
        signal: ctrl.signal,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        lastErr = new Error(`${model}: ${r.status} ${data?.error?.message || ''}`.slice(0, 300));
        if (r.status === 404 || r.status === 400) continue; // modelo no disponible: probamos el siguiente
        throw lastErr;
      }
      const cand = data.candidates?.[0];
      const text = (cand?.content?.parts || []).map((p) => p.text || '').join('');
      const json = text.match(/\{[\s\S]*\}/);
      if (!json) throw new Error('Gemini no devolvió JSON: ' + text.slice(0, 200));
      const v = JSON.parse(json[0]);
      const fuentes = (cand?.groundingMetadata?.groundingChunks || [])
        .map((g) => g.web)
        .filter((w) => w && w.uri)
        .slice(0, 3)
        .map((w) => ({ title: clean(w.title || 'Fuente', 80), uri: w.uri }));
      return {
        esFutbol: v.esFutbol !== false,
        respuestaUnica: v.respuestaUnica !== false,
        respuestaCorrecta: clean(v.respuestaCorrecta, 120),
        preguntadorAcierta: v.preguntadorAcierta === true,
        rivalAcierta: v.rivalAcierta === true,
        explicacion: clean(v.explicacion, 400),
        fuentes,
      };
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('Sin modelos disponibles');
}

function dispute(room) {
  if (room.phase !== 'challenge-review') return;
  const answerer = P(room, other(room.turn));
  room.challenge.disputed = true;
  log(room, `${answerer.name} reclama: dice que la respuesta de ${P(room, room.turn).name} está mal`);

  if (!JUDGE_ENABLED) return manualDispute(room);

  const c = room.challenge;
  setPhase(room, 'judging', T.judging, () => {
    // si Google tarda demasiado, decide el que preguntó como antes
    log(room, 'Google tardó demasiado, decide el que preguntó');
    manualDispute(room, true);
  });
  askGemini(c)
    .then((v) => {
      if (room.phase !== 'judging' || room.challenge !== c) return;
      applyVerdict(room, v);
    })
    .catch((err) => {
      console.error('Árbitro Google falló:', err.message);
      if (room.phase !== 'judging' || room.challenge !== c) return;
      log(room, 'No se pudo consultar a Google, decide el que preguntó');
      manualDispute(room, true);
    });
}

// Plan B si no hay árbitro: el que preguntó reconoce el error o se anula (máximo 2 reclamos)
function manualDispute(room, fromJudge = false) {
  const answerer = P(room, other(room.turn));
  if (!fromJudge) {
    if (answerer.disputesLeft <= 0) return;
    answerer.disputesLeft--;
  }
  setPhase(room, 'dispute', T.dispute, () => resolveDispute(room, false));
}

function applyVerdict(room, v) {
  const c = room.challenge;
  const asker = room.turn;
  const answerer = other(asker);
  c.verdict = v;
  let over = false;
  if (!v.esFutbol || !v.respuestaUnica) {
    c.resolution = 'invalid';
    const why = !v.esFutbol ? 'la pregunta no era de fútbol' : 'la pregunta tenía más de una respuesta';
    over = loseLife(room, asker, why);
  } else if (!v.preguntadorAcierta) {
    c.resolution = 'asker-wrong';
    P(room, asker).skipNext = true;
    over = loseLife(room, asker, 'Google dice que su respuesta estaba mal');
    if (!over) log(room, `${P(room, asker).name} pierde su próximo turno`);
  } else if (v.rivalAcierta) {
    c.resolution = 'both-right';
    log(room, 'Google dice que las dos respuestas valen: nadie pierde vida');
  } else {
    c.resolution = 'bad-claim';
    over = loseLife(room, answerer, 'reclamó y la respuesta estaba bien');
  }
  if (over) return;
  setPhase(room, 'challenge-result', T.verdict, () => endTurn(room));
}

function resolveDispute(room, askerAdmits) {
  if (room.phase !== 'dispute') return;
  const asker = room.turn;
  if (askerAdmits) {
    room.challenge.resolution = 'asker-wrong';
    P(room, asker).skipNext = true;
    if (loseLife(room, asker, 'puso mal la respuesta de su desafío')) return;
    log(room, `${P(room, asker).name} pierde su próximo turno`);
  } else {
    room.challenge.resolution = 'annulled';
    log(room, 'Desafío anulado: nadie pierde vida');
  }
  setPhase(room, 'challenge-result', T.reveal, () => endTurn(room));
}

function startGame(room) {
  room.rematch.clear();
  room.phase = 'starting';
  room.winner = null;
  room.log = [];
  // el mazo de preguntas sigue entre revanchas, así no se repiten
  room.players.forEach((p) => {
    p.lives = room.settings.lives;
    p.challengesLeft = room.settings.challenges;
    p.disputesLeft = 2;
    p.skipNext = false;
  });
  room.turn = Math.floor(Math.random() * 2);
  log(room, `Arranca ${P(room, room.turn).name}`);
  startTurn(room);
}

// Lo que ve cada jugador (sin spoilers)
function viewFor(room, me) {
  const revealBank = room.phase === 'bank-result' || room.phase === 'over';
  const c = room.challenge;
  const isAsker = me === room.turn;
  let challenge = null;
  if (c) {
    const showAnswer = isAsker || ['challenge-review', 'judging', 'dispute', 'challenge-result', 'over'].includes(room.phase);
    challenge = {
      q: c.q,
      options: c.options,
      ok: showAnswer ? c.ok : null,
      given: c.given,
      correct: c.correct,
      disputed: c.disputed,
      resolution: c.resolution,
      verdict: c.verdict || null,
    };
  }
  return {
    code: room.code,
    category: room.category,
    categoryName: categoryName(room.category),
    settings: room.settings,
    judgeEnabled: JUDGE_ENABLED,
    me,
    turn: room.turn,
    phase: room.phase,
    deadline: room.deadline,
    now: Date.now(),
    players: room.players.map((p) => ({
      name: p.name,
      lives: p.lives,
      challengesLeft: p.challengesLeft,
      disputesLeft: p.disputesLeft,
      skipNext: p.skipNext,
      connected: p.connected,
    })),
    bank: room.bank && {
      q: room.bank.q,
      options: room.bank.options,
      picked: room.bank.picked,
      answer: revealBank ? room.bank.answer : null,
    },
    challenge,
    log: room.log.slice(-12),
    winner: room.winner,
    rematch: [...room.rematch],
  };
}

function broadcast(room) {
  room.players.forEach((p, i) => {
    const s = sockets.get(p.token);
    if (s && p.connected) s.emit('state', viewFor(room, i));
  });
}

function destroyRoom(room) {
  clearTimeout(room.timer);
  room.players.forEach((p) => {
    clearTimeout(p.dcTimer);
    if (tokenRoom.get(p.token) === room.code) tokenRoom.delete(p.token);
  });
  rooms.delete(room.code);
}

function leaveRoom(token) {
  const code = tokenRoom.get(token);
  const room = code && rooms.get(code);
  tokenRoom.delete(token);
  if (!room) return;
  const idx = room.players.findIndex((p) => p.token === token);
  if (idx === -1) return;
  if (room.players.length === 1 || room.phase === 'waiting') return destroyRoom(room);
  if (room.phase !== 'over') {
    room.winner = other(idx);
    log(room, `${P(room, idx).name} abandonó. Ganó ${P(room, other(idx)).name}`);
  }
  room.players[idx].connected = false;
  setPhase(room, 'over', 0);
  const rest = room.players[other(idx)];
  const s = sockets.get(rest.token);
  if (s) s.emit('opponent-left');
  destroyRoom(room);
}

function removeFromQueue(token) {
  const i = queue.findIndex((q) => q.token === token);
  if (i !== -1) queue.splice(i, 1);
}

wss.on('connection', (ws) => {
  const socket = wrapSocket(ws);
  let token = null;
  let name = 'Jugador';

  const room = () => rooms.get(tokenRoom.get(token));
  const myIndex = (r) => r.players.findIndex((p) => p.token === token);
  const fail = (msg) => socket.emit('toast', msg);

  socket.on('hello', (data) => {
    token = clean(data?.token, 40) || rid(16);
    name = clean(data?.name, 20) || 'Jugador';
    const prev = sockets.get(token);
    if (prev && prev.id !== socket.id) prev.disconnect(true);
    sockets.set(token, socket);
    socket.emit('hello', { token });
    // reconexión
    const r = room();
    if (r) {
      const i = myIndex(r);
      if (i !== -1) {
        clearTimeout(r.players[i].dcTimer);
        r.players[i].connected = true;
        r.players[i].name = name || r.players[i].name;
        broadcast(r);
      }
    }
  });

  socket.on('room:create', (data) => {
    if (!token) return;
    leaveRoom(token);
    removeFromQueue(token);
    const category = getPool(data?.category) ? data.category : 'mix';
    const r = makeRoom(category, data);
    addPlayer(r, token, name);
    broadcast(r);
  });

  socket.on('room:join', (data) => {
    if (!token) return;
    const code = clean(data?.code, 6).toUpperCase();
    const r = rooms.get(code);
    if (!r) return fail('No existe esa sala');
    if (r.players.some((p) => p.token === token)) return broadcast(r);
    if (r.players.length >= 2) return fail('La sala está llena');
    leaveRoom(token);
    removeFromQueue(token);
    addPlayer(r, token, name);
    startGame(r);
  });

  socket.on('queue:join', (data) => {
    if (!token) return;
    leaveRoom(token);
    removeFromQueue(token);
    const category = getPool(data?.category) ? data.category : 'mix';
    const rival = queue.find((q) => q.token !== token && (q.category === category || q.category === 'mix' || category === 'mix'));
    if (rival) {
      removeFromQueue(rival.token);
      const cat = rival.category === 'mix' ? category : rival.category;
      const r = makeRoom(cat, { lives: 3, challenges: 3 });
      addPlayer(r, rival.token, rival.name);
      addPlayer(r, token, name);
      startGame(r);
    } else {
      queue.push({ token, name, category });
      socket.emit('queue:waiting', { category: categoryName(category) });
    }
  });

  socket.on('queue:leave', () => token && removeFromQueue(token));
  socket.on('room:leave', () => {
    if (!token) return;
    removeFromQueue(token);
    leaveRoom(token);
    socket.emit('left');
  });

  // ----- acciones de juego -----
  socket.on('game:choose', (data) => {
    const r = room();
    if (!r || r.phase !== 'choose' || myIndex(r) !== r.turn) return;
    if (data?.mode === 'challenge' && P(r, r.turn).challengesLeft > 0) startWriting(r);
    else startBank(r);
  });

  socket.on('game:answer', (data) => {
    const r = room();
    if (!r || r.phase !== 'bank' || myIndex(r) !== r.turn) return;
    const idx = Number(data?.index);
    if (!(idx >= 0 && idx < 4)) return;
    answerBank(r, idx);
  });

  socket.on('challenge:submit', (data) => {
    const r = room();
    if (!r || r.phase !== 'writing' || myIndex(r) !== r.turn) return;
    const err = submitChallenge(r, data);
    if (err) fail(err);
  });

  socket.on('challenge:answer', (data) => {
    const r = room();
    if (!r || r.phase !== 'challenge-answer' || myIndex(r) !== other(r.turn)) return;
    answerChallenge(r, data?.value ?? '');
  });

  socket.on('challenge:accept', () => {
    const r = room();
    if (!r || myIndex(r) !== other(r.turn)) return;
    acceptMiss(r);
  });

  socket.on('challenge:dispute', () => {
    const r = room();
    if (!r || myIndex(r) !== other(r.turn)) return;
    dispute(r);
  });

  socket.on('challenge:resolve', (data) => {
    const r = room();
    if (!r || myIndex(r) !== r.turn) return;
    resolveDispute(r, !!data?.admit);
  });

  socket.on('game:rematch', () => {
    const r = room();
    if (!r || r.phase !== 'over') return;
    r.rematch.add(myIndex(r));
    if (r.rematch.size === 2) startGame(r);
    else broadcast(r);
  });

  socket.on('disconnect', () => {
    if (!token || sockets.get(token) !== socket) return;
    sockets.delete(token);
    removeFromQueue(token);
    const r = room();
    if (!r) return;
    const i = myIndex(r);
    if (i === -1) return;
    if (r.phase === 'waiting' || r.phase === 'over') return leaveRoom(token);
    r.players[i].connected = false;
    broadcast(r);
    const t = token;
    r.players[i].dcTimer = setTimeout(() => leaveRoom(t), T.reconnect * 1000);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`⚽ FutQuiz corriendo en http://localhost:${PORT}`);
  console.log(JUDGE_ENABLED ? '🔎 Árbitro con Google: activado' : '🔎 Árbitro con Google: desactivado (falta GEMINI_API_KEY)');
  // IPs de la red local, para entrar desde el celu conectado al mismo WiFi
  const nets = require('os').networkInterfaces();
  Object.values(nets).flat().filter((n) => n && n.family === 'IPv4' && !n.internal)
    .forEach((n) => console.log(`📱 Desde el celu (mismo WiFi): http://${n.address}:${PORT}`));
});

module.exports = { freeTextMatches };
