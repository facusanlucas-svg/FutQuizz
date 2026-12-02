/* FutQuiz — cliente */
// Si la página la sirve el propio servidor (npm start) usa la misma dirección.
// Si la abrís con doble clic o con Live Server, busca el servidor en localhost:3000.
const SERVED_BY_NODE = location.protocol.startsWith('http') && !['5500', '5501', '5173', '8080'].includes(location.port);
const SERVER = SERVED_BY_NODE ? '' : 'http://localhost:3000';
const WS_URL = SERVED_BY_NODE ? (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws' : 'ws://localhost:3000/ws';
const SHARE_BASE = SERVED_BY_NODE ? location.origin + '/' : location.href.split('#')[0];
let serverUp = false;
const $app = document.getElementById('app');
const $name = document.getElementById('nameInput');

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const mount = (...nodes) => { $app.replaceChildren(...nodes.filter(Boolean)); };
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}
const api = async (url, opts) => {
  let r;
  try { r = await fetch(SERVER + url, opts); }
  catch { return localApi(url, opts); } // sin servidor: modo local
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || 'Error');
  return data;
};

// ---------- modo sin servidor (solo y crear quiz, guardado en este navegador) ----------
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const localCustom = () => { try { return JSON.parse(localStorage.getItem('fq_custom') || '[]'); } catch { return []; } };
function localApi(url, opts) {
  const builtin = window.FUTQUIZ_QUIZZES || [];
  if (url === '/api/categories') return {
    builtin: builtin.map(({ id, name, emoji, desc, questions }) => ({ id, name, emoji, desc, count: questions.length })),
    custom: localCustom().reverse().map(({ id, name, emoji, desc, author, questions }) => ({ id: 'custom:' + id, name, emoji, desc, author: author + ' · guardado en este navegador', count: questions.length })),
  };
  if (url.startsWith('/api/quiz/')) {
    const id = decodeURIComponent(url.slice(10).split('?')[0]);
    let pool, name;
    if (id === 'mix') { pool = builtin.flatMap((c) => c.questions); name = 'Mezcla'; }
    else if (id.startsWith('custom:')) { const c = localCustom().find((c) => c.id === id.slice(7)); pool = c?.questions; name = c?.name; }
    else { const c = builtin.find((c) => c.id === id); pool = c?.questions; name = c?.name; }
    if (!pool) throw new Error('No existe ese quiz');
    const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || 10;
    return { name, questions: shuffle(pool).slice(0, n).map((q) => { const options = shuffle([q.ok, ...q.bad]); return { q: q.q, options, answer: options.indexOf(q.ok) }; }) };
  }
  if (url === '/api/custom') {
    const b = JSON.parse(opts.body);
    if (!b.name.trim()) throw new Error('Ponele un nombre al quiz');
    const questions = b.questions.map((q) => ({ q: q.q.trim(), ok: q.ok.trim(), bad: q.bad.map((x) => x.trim()).filter(Boolean) }));
    if (questions.length < 3) throw new Error('El quiz necesita al menos 3 preguntas');
    const bad = questions.findIndex((q) => !q.q || !q.ok || q.bad.length < 3);
    if (bad !== -1) throw new Error(`La pregunta ${bad + 1} está incompleta`);
    const quiz = { id: Math.random().toString(36).slice(2, 8), name: b.name.trim(), emoji: b.emoji || '⚽', desc: b.desc, author: b.author, questions };
    localStorage.setItem('fq_custom', JSON.stringify([...localCustom(), quiz]));
    return { id: 'custom:' + quiz.id };
  }
  throw new Error('Necesitás el servidor prendido (npm start)');
}
const hearts = (n, max) => '❤️'.repeat(Math.max(0, n)) + '🖤'.repeat(Math.max(0, max - n));

// ---------- nombre ----------
$name.value = localStorage.getItem('fq_name') || '';
const myName = () => $name.value.trim() || 'Jugador';
let nameDebounce;
$name.addEventListener('input', () => {
  localStorage.setItem('fq_name', $name.value.trim());
  clearTimeout(nameDebounce);
  nameDebounce = setTimeout(sayHello, 400);
});

// ---------- socket ----------
// WebSocket nativo con reconexión automática
const socket = (() => {
  const handlers = {};
  let ws = null, retry = 0;
  const connect = () => {
    ws = new WebSocket(WS_URL);
    ws.onopen = () => { retry = 0; serverUp = true; handlers.connect && handlers.connect(); if (route().name === 'online') renderLobby(); };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handlers[msg.e] && handlers[msg.e](msg.d);
    };
    ws.onclose = () => {
      retry++;
      if (serverUp && retry === 2) toast('Se cortó la conexión, reconectando…');
      if (retry === 1) { serverUp = false; if (route().name === 'online') renderLobby(); }
      setTimeout(connect, Math.min(5000, 500 * retry));
    };
  };
  setTimeout(connect, 0);
  return {
    on: (e, fn) => (handlers[e] = fn),
    emit: (e, d) => ws && ws.readyState === 1 && ws.send(JSON.stringify({ e, d })),
  };
})();
let token = localStorage.getItem('fq_token') || '';
let online = null; // último estado de la partida
let clockOffset = 0;
let queued = null;

function sayHello() { socket.emit('hello', { token, name: myName() }); }
socket.on('connect', sayHello);
socket.on('hello', (d) => { token = d.token; localStorage.setItem('fq_token', token); });
socket.on('toast', toast);
socket.on('queue:waiting', (d) => { queued = d.category; if (route().name === 'online') renderLobby(); });
socket.on('opponent-left', () => { toast('Tu rival se fue de la partida'); });
socket.on('left', () => { online = null; location.hash = '#/online'; });
socket.on('state', (s) => {
  clockOffset = s.now - Date.now();
  online = s;
  queued = null;
  if (route().name !== 'game') location.hash = '#/partida';
  else renderGame();
});

// ---------- router ----------
function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const [p, qs] = hash.split('?');
  const parts = p.split('/').filter(Boolean);
  const params = new URLSearchParams(qs || '');
  if (!parts.length) return { name: 'home' };
  if (parts[0] === 'solo') return { name: 'solo', id: decodeURIComponent(parts[1] || 'mix') };
  if (parts[0] === 'online') return { name: 'online', code: params.get('sala'), category: params.get('cat') };
  if (parts[0] === 'partida') return { name: 'game' };
  if (parts[0] === 'crear') return { name: 'create' };
  return { name: 'home' };
}
function render() {
  const r = route();
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const nav = a.dataset.nav;
    a.classList.toggle('active', nav === r.name || (nav === 'online' && r.name === 'game') || (nav === 'home' && r.name === 'solo'));
  });
  stopSolo();
  lastStageKey = null;
  if (r.name === 'home') return renderHome();
  if (r.name === 'solo') return renderSolo(r.id);
  if (r.name === 'online') {
    if (r.code) {
      const code = r.code.toUpperCase();
      history.replaceState(null, '', '#/online');
      socket.emit('room:join', { code });
    }
    return renderLobby(r.category);
  }
  if (r.name === 'game') return online ? renderGame() : (location.hash = '#/online');
  if (r.name === 'create') return renderCreate();
}
window.addEventListener('hashchange', render);

// ---------- HOME ----------
let catsCache = null;
async function loadCats() {
  catsCache = await api('/api/categories');
  return catsCache;
}
function catCard(c) {
  return h('div', { class: 'card cat', onclick: () => (location.hash = '#/solo/' + encodeURIComponent(c.id)) },
    h('div', { class: 'emoji' }, c.emoji || '⚽'),
    h('div', { class: 'title' }, c.name),
    h('div', { class: 'desc' }, c.desc || ''),
    h('div', { class: 'meta' }, `${c.count} preguntas${c.author ? ' · por ' + c.author : ''}`),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: (e) => { e.stopPropagation(); location.hash = '#/solo/' + encodeURIComponent(c.id); } }, 'Jugar'),
      h('button', { class: 'btn ghost', onclick: (e) => { e.stopPropagation(); location.hash = '#/online?cat=' + encodeURIComponent(c.id); } }, 'Online 1v1'),
    ),
  );
}
async function renderHome() {
  mount(h('p', { class: 'sub' }, 'Cargando…'));
  const { builtin, custom } = await loadCats();
  const total = builtin.reduce((a, c) => a + c.count, 0);
  mount(
    h('div', { class: 'hero' },
      h('div', {},
        h('h1', {}, '¿Cuánto sabés de ', h('span', {}, 'fútbol'), '?'),
        h('p', { class: 'sub' }, 'Elegí un quiz y jugá solo, o desafiá a alguien online: pregunta y pregunta hasta que uno pierda las 3 vidas.'),
      ),
      h('div', { class: 'row' },
        h('a', { class: 'btn primary big', href: '#/online' }, '⚔️ Jugar online'),
        h('a', { class: 'btn ghost big', href: '#/crear' }, '✏️ Crear quiz'),
      ),
    ),
    h('div', { class: 'grid' },
      ...builtin.map(catCard),
      catCard({ id: 'mix', name: 'Mezcla', emoji: '🎲', desc: 'Un poco de todo, al azar', count: total }),
    ),
    h('div', { class: 'section-title' },
      h('h2', {}, 'Hechos por la gente'),
      h('a', { class: 'btn ghost', href: '#/crear' }, '+ Crear el tuyo'),
    ),
    custom.length ? h('div', { class: 'grid' }, ...custom.map(catCard)) : h('div', { class: 'empty' }, 'Todavía no hay quizzes creados. Hacé el primero.'),
  );
}

// ---------- SOLO ----------
let soloTimer = null;
function stopSolo() { clearInterval(soloTimer); soloTimer = null; }
async function renderSolo(id) {
  mount(h('p', { class: 'sub' }, 'Cargando…'));
  let data;
  try { data = await api('/api/quiz/' + encodeURIComponent(id) + '?n=500'); }
  catch (e) { return mount(h('div', { class: 'empty' }, e.message)); }
  // Elegimos 10 priorizando las que todavía no te tocaron en este quiz.
  // Cuando ya viste todas, se reinicia el registro.
  const seenKey = 'fq_seen_' + id;
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(seenKey) || '[]'); } catch {}
  const fresh = data.questions.filter((q) => !seen.includes(q.q));
  const rest = data.questions.filter((q) => seen.includes(q.q));
  const qs = [...fresh, ...rest].slice(0, 10);
  if (fresh.length < 10) seen = [];
  try { localStorage.setItem(seenKey, JSON.stringify([...seen, ...qs.map((q) => q.q)])); } catch {}
  let i = 0, score = 0, streak = 0, best = 0;
  const SECS = 15;

  const show = () => {
    stopSolo();
    if (i >= qs.length) return finish();
    const q = qs[i];
    let left = SECS * 10;
    const bar = h('div');
    const timer = h('div', { class: 'timer' }, bar);
    const opts = q.options.map((o, k) => h('button', { class: 'opt', onclick: () => pick(k) }, o));
    const pick = (k) => {
      stopSolo();
      opts.forEach((b, j) => {
        b.disabled = true;
        if (j === q.answer) b.classList.add('correct');
        else if (j === k) b.classList.add('wrong');
      });
      if (k === q.answer) { score++; streak++; best = Math.max(best, streak); } else streak = 0;
      setTimeout(() => { i++; show(); }, 1400);
    };
    mount(h('div', { class: 'qbox' },
      h('div', { class: 'progress' }, h('span', {}, `${data.name} · ${i + 1}/${qs.length}`), h('span', {}, `✅ ${score}${streak > 1 ? ` · 🔥 racha ${streak}` : ''}`)),
      timer,
      h('div', { class: 'qtext' }, q.q),
      h('div', { class: 'options' }, ...opts),
    ));
    soloTimer = setInterval(() => {
      left--;
      bar.style.width = (left / (SECS * 10)) * 100 + '%';
      timer.classList.toggle('low', left < 50);
      if (left <= 0) pick(-1);
    }, 100);
  };

  const finish = () => {
    const pct = score / qs.length;
    const msg = pct === 1 ? 'Perfecto. Sos una enciclopedia.' : pct >= .7 ? 'Muy bien, sabés bastante.' : pct >= .4 ? 'Ahí ahí. Se puede mejorar.' : 'Uff. A mirar más fútbol.';
    mount(h('div', { class: 'result card' },
      h('div', { class: 'sub' }, data.name),
      h('div', { class: 'score' }, `${score}/${qs.length}`),
      h('h3', {}, msg),
      best > 2 ? h('p', { class: 'sub' }, `Mejor racha: ${best} seguidas`) : null,
      h('div', { class: 'row', style: 'justify-content:center' },
        h('button', { class: 'btn primary', onclick: () => renderSolo(id) }, 'Otra vez'),
        h('a', { class: 'btn ghost', href: '#/online?cat=' + encodeURIComponent(id) }, 'Desafiar a alguien con este quiz'),
        h('a', { class: 'btn ghost', href: '#/' }, 'Volver'),
      ),
    ));
  };
  show();
}

// ---------- LOBBY ONLINE ----------
async function renderLobby(presetCat) {
  const { builtin, custom } = catsCache || (await loadCats());
  if (route().name !== 'online') return;
  const sel = h('select', {},
    h('option', { value: 'mix' }, '🎲 Mezcla'),
    ...builtin.map((c) => h('option', { value: c.id }, `${c.emoji} ${c.name}`)),
    ...custom.map((c) => h('option', { value: c.id }, `${c.emoji} ${c.name} (comunidad)`)),
  );
  sel.value = presetCat && [...sel.options].some((o) => o.value === presetCat) ? presetCat : sel.value;
  const lives = h('select', {}, h('option', { value: 1 }, '1 vida (muerte súbita)'), h('option', { value: 3 }, '3 vidas'), h('option', { value: 5 }, '5 vidas'));
  lives.value = '3';
  const chall = h('input', { type: 'number', min: 0, max: 10, value: 3 });
  const code = h('input', { placeholder: 'ABCD', maxlength: 4, style: 'text-transform:uppercase;letter-spacing:4px;font-weight:800' });

  mount(
    h('h1', {}, 'Online 1v1'),
    serverUp ? null : h('div', { class: 'banner bad' },
      h('b', {}, 'No hay conexión con el servidor. '),
      'Para jugar online abrí una terminal en la carpeta del juego, corré ', h('code', {}, 'npm install'), ' y ', h('code', {}, 'npm start'),
      ', y entrá a ', h('a', { href: 'http://localhost:3000' }, 'http://localhost:3000'), '. Los quizzes solos y crear quiz andan igual.'),
    h('p', { class: 'sub' }, 'Turnos alternados. En tu turno respondés una pregunta del banco o le hacés vos una pregunta a tu rival. El primero que pierde todas las vidas, pierde.'),
    queued
      ? h('div', { class: 'banner warn row', style: 'justify-content:space-between' },
          h('span', { class: 'pulse' }, `Buscando rival en "${queued}"…`),
          h('button', { class: 'btn ghost', onclick: () => { socket.emit('queue:leave'); queued = null; renderLobby(); } }, 'Cancelar'))
      : null,
    h('div', { class: 'lobby' },
      h('div', { class: 'card stack' },
        h('h3', {}, 'Crear sala'),
        h('label', { class: 'f' }, 'Categoría', sel),
        h('div', { class: 'row', style: 'flex-wrap:nowrap' },
          h('label', { class: 'f', style: 'flex:1' }, 'Vidas', lives),
          h('label', { class: 'f', style: 'flex:1' }, 'Preguntas propias por jugador', chall),
        ),
        h('button', { class: 'btn primary', onclick: () => socket.emit('room:create', { category: sel.value, lives: Number(lives.value), challenges: Number(chall.value) }) }, 'Crear sala y pasar el código'),
        h('button', { class: 'btn ghost', onclick: () => socket.emit('queue:join', { category: sel.value }) }, '🎲 Buscar rival al azar'),
      ),
      h('div', { class: 'card stack' },
        h('h3', {}, 'Unirme con código'),
        h('label', { class: 'f' }, 'Código de sala', code),
        h('button', { class: 'btn primary', onclick: () => code.value.trim() && socket.emit('room:join', { code: code.value.trim().toUpperCase() }) }, 'Entrar'),
        h('div', { class: 'hint' },
          h('b', {}, 'Cómo funcionan las preguntas propias: '),
          'escribís una pregunta y la respuesta. Si tu rival la erra, pierde una vida. Si reclama, se revisa en Google: si tu respuesta estaba mal perdés vos la vida y tu próximo turno; si la pregunta no es de fútbol o tiene más de una respuesta posible, también perdés vos una vida; y si estaba todo bien, el que reclamó pierde una vida.'),
      ),
    ),
  );
}

// ---------- PARTIDA ONLINE ----------
let lastStageKey = null;
let $stage = null, $board = null, $log = null, $timerBar = null, $timerWrap = null;
let tick = null;

function renderGame() {
  const s = online;
  if (!s) return;
  if (!$stage || !document.body.contains($stage)) {
    $board = h('div', { class: 'board' });
    $timerBar = h('div');
    $timerWrap = h('div', { class: 'timer' }, $timerBar);
    $stage = h('div', { class: 'card stage' });
    $log = h('div', { class: 'log' });
    mount(
      $board,
      h('div', { class: 'layout' },
        h('div', {}, $timerWrap, $stage),
        h('div', { class: 'card' }, h('h3', {}, 'Relato'), $log,
          h('button', { class: 'btn ghost', style: 'margin-top:14px;width:100%', onclick: () => { if (!online || online.phase === 'over' || online.phase === 'waiting' || confirm('¿Abandonar la partida? Perdés automáticamente.')) socket.emit('room:leave'); } }, 'Salir')),
      ),
    );
    lastStageKey = null;
    clearInterval(tick);
    tick = setInterval(updateTimer, 200);
  }
  renderBoard(s);
  $log.replaceChildren(...s.log.map((l) => h('div', {}, l.text)));
  $log.scrollTop = $log.scrollHeight;

  // Solo re-dibujo el centro si cambió la situación (así no se borra lo que estás escribiendo)
  const key = [s.phase, s.turn, s.bank?.q, s.bank?.picked, s.challenge?.q, s.challenge?.given, s.challenge?.resolution, s.rematch.join(), s.players.map((p) => p.connected).join()].join('|');
  if (key !== lastStageKey) {
    const needsMe = (s.phase === 'choose' && s.turn === s.me) || (s.phase === 'challenge-answer' && s.turn !== s.me) ||
      (s.phase === 'challenge-review' && s.turn !== s.me) || (s.phase === 'dispute' && s.turn === s.me);
    if (needsMe && lastStageKey !== null && navigator.vibrate) navigator.vibrate(60);
    lastStageKey = key;
    $stage.replaceChildren(...stage(s).filter(Boolean));
    if (window.innerWidth < 860 && $board.getBoundingClientRect().top < 0) window.scrollTo({ top: 0, behavior: 'smooth' });
    const first = $stage.querySelector('[data-autofocus]');
    if (first && (first.tagName !== 'BUTTON' || window.matchMedia('(hover: hover)').matches)) first.focus({ preventScroll: true });
  }
  updateTimer();
}

function updateTimer() {
  const s = online;
  if (!s || !$timerBar) return;
  if (!s.deadline || s.phase.endsWith('result')) { $timerWrap.style.visibility = 'hidden'; return; }
  $timerWrap.style.visibility = 'visible';
  const total = { choose: 15, bank: 20, writing: 90, 'challenge-answer': 40, 'challenge-review': 25, judging: 35, dispute: 30 }[s.phase] || 20;
  const left = Math.max(0, (s.deadline - (Date.now() + clockOffset)) / 1000);
  $timerBar.style.width = Math.min(100, (left / total) * 100) + '%';
  $timerWrap.classList.toggle('low', left < 5);
}

function renderBoard(s) {
  const card = (p, i) => p
    ? h('div', { class: 'player' + (i === s.turn && s.phase !== 'waiting' && s.phase !== 'over' ? ' turn' : '') + (i === 1 ? ' right' : '') },
        h('div', { class: 'pname' }, p.name, i === s.me ? ' (vos)' : '', p.connected ? '' : ' · 📡 desconectado'),
        h('div', { class: 'hearts' }, hearts(p.lives, s.settings.lives)),
        h('div', { class: 'small' }, `🎯 ${p.challengesLeft} preguntas propias${s.judgeEnabled ? '' : ` · ⚖️ ${p.disputesLeft} reclamos`}${p.skipNext ? ' · ⏭️ pierde el próximo turno' : ''}`))
    : h('div', { class: 'player' + (i === 1 ? ' right' : '') }, h('div', { class: 'pname pulse' }, 'Esperando rival…'));
  $board.replaceChildren(card(s.players[0], 0), h('div', { class: 'vs' }, 'VS', h('div', { class: 'code' }, `SALA ${s.code} · ${s.categoryName}`)), card(s.players[1], 1));
}

function optionButtons(options, { onPick, answer = null, picked = null, disabled = false }) {
  return h('div', { class: 'options' }, ...options.map((o, k) => {
    const cls = ['opt'];
    if (answer != null && k === answer) cls.push('correct');
    else if (answer != null && k === picked) cls.push('wrong');
    return h('button', { class: cls.join(' '), disabled: disabled || answer != null, onclick: () => onPick && onPick(k) }, o);
  }));
}

function stage(s) {
  const me = s.me, rivalIdx = 1 - me;
  const meP = s.players[me], rival = s.players[rivalIdx];
  const myTurn = s.turn === me;
  const turnName = s.players[s.turn]?.name;
  const c = s.challenge;

  switch (s.phase) {
    case 'waiting': {
      const link = `${SHARE_BASE}#/online?sala=${s.code}`;
      return [h('div', { class: 'waiting' },
        h('p', { class: 'sub' }, 'Pasale este código a tu rival'),
        h('div', { class: 'bigcode' }, s.code),
        h('p', { class: 'hint' }, link),
        h('div', { class: 'row', style: 'justify-content:center' },
          h('button', { class: 'btn primary', onclick: () => {
            if (navigator.share && !window.matchMedia('(hover: hover)').matches) navigator.share({ title: 'FutQuiz', text: `Jugá conmigo, sala ${s.code}`, url: link }).catch(() => {});
            else navigator.clipboard?.writeText(link).then(() => toast('Link copiado'), () => toast(link));
          } }, 'Compartir link'),
        ),
        h('p', { class: 'pulse sub', style: 'margin-top:20px' }, 'Esperando que entre alguien…'),
      )];
    }

    case 'choose':
      if (!myTurn) return [h('div', { class: 'waiting' }, h('h3', { class: 'pulse' }, `${turnName} está eligiendo qué hacer…`))];
      return [
        h('h2', {}, 'Tu turno'),
        h('div', { class: 'choice' },
          h('button', { class: 'btn primary big', onclick: () => socket.emit('game:choose', { mode: 'bank' }), 'data-autofocus': true },
            '❓ Responder una pregunta', h('small', {}, `Del quiz: ${s.categoryName}`)),
          h('button', { class: 'btn big', onclick: () => socket.emit('game:choose', { mode: 'challenge' }) },
            `🎯 Hacerle una pregunta a ${rival.name}`, h('small', {}, `Te quedan ${meP.challengesLeft}. Ojo: si ponés mal la respuesta, la vida la perdés vos.`)),
        ),
        h('p', { class: 'hint' }, 'Si no elegís a tiempo te toca una del banco.'),
      ];

    case 'bank':
    case 'bank-result': {
      const b = s.bank;
      const done = s.phase === 'bank-result';
      let banner = null;
      if (done) {
        const ok = b.picked === b.answer;
        const who = myTurn ? 'Vos' : turnName;
        banner = h('div', { class: 'banner ' + (ok ? 'good' : 'bad') }, ok ? `✅ ${who} la acert${myTurn ? 'aste' : 'ó'}` : b.picked === -1 ? `⏱️ Se acabó el tiempo` : `❌ ${who} le err${myTurn ? 'aste' : 'ó'}`);
      }
      return [
        banner,
        h('div', { class: 'progress' }, h('span', {}, myTurn ? 'Te toca responder' : `Responde ${turnName}`), h('span', {}, s.categoryName)),
        h('div', { class: 'qtext' }, b.q),
        optionButtons(b.options, { onPick: (k) => socket.emit('game:answer', { index: k }), answer: b.answer, picked: b.picked, disabled: !myTurn }),
      ];
    }

    case 'writing': {
      if (!myTurn) return [h('div', { class: 'waiting' }, h('h3', { class: 'pulse' }, `👀 ${turnName} te está escribiendo una pregunta…`), h('p', { class: 'sub' }, 'Andá calentando.'))];
      const q = h('textarea', { rows: 2, maxlength: 200, placeholder: 'Ej: ¿Quién le hizo el gol a Holanda en el 78 en el alargue?', 'data-autofocus': true });
      const ok = h('input', { maxlength: 80, placeholder: 'Respuesta correcta' });
      const bads = [1, 2, 3].map((n) => h('input', { maxlength: 80, placeholder: `Opción incorrecta ${n} (opcional)` }));
      const send = () => socket.emit('challenge:submit', { q: q.value, ok: ok.value, bad: bads.map((b) => b.value) });
      return [
        h('h2', {}, `Tu pregunta para ${rival.name}`),
        h('div', { class: 'stack' },
          h('label', { class: 'f' }, 'Pregunta', q),
          h('label', { class: 'f' }, 'Respuesta correcta (podés poner alternativas con "/", ej: Kempes / Mario Kempes)', ok),
          h('div', { class: 'qedit' }, h('div', { class: 'opts' }, ...bads)),
          h('p', { class: 'hint' }, 'Si completás las 3 incorrectas es multiple choice. Si las dejás vacías, tu rival escribe la respuesta (se aceptan errores de tipeo chicos y el apellido solo).'),
          s.judgeEnabled ? h('p', { class: 'hint' }, '⚠️ Si tu rival reclama, se revisa en Google: si la pregunta no es de fútbol, tiene más de una respuesta posible o pusiste mal la respuesta, perdés vos una vida.') : null,
          h('button', { class: 'btn primary big', onclick: send }, 'Mandar pregunta 🎯'),
        ),
      ];
    }

    case 'challenge-answer': {
      if (myTurn) {
        return [
          h('div', { class: 'banner warn' }, `Le preguntaste a ${rival.name}. Esperando su respuesta…`),
          h('div', { class: 'qtext' }, c.q),
          h('p', { class: 'sub' }, `Tu respuesta: ${c.ok}`),
          c.options ? optionButtons(c.options, { disabled: true }) : null,
        ];
      }
      if (c.options) {
        return [
          h('div', { class: 'banner warn' }, `🎯 Pregunta de ${turnName}`),
          h('div', { class: 'qtext' }, c.q),
          optionButtons(c.options, { onPick: (k) => socket.emit('challenge:answer', { value: k }) }),
        ];
      }
      const inp = h('input', { maxlength: 80, placeholder: 'Escribí tu respuesta', 'data-autofocus': true,
        onkeydown: (e) => e.key === 'Enter' && inp.value.trim() && socket.emit('challenge:answer', { value: inp.value }) });
      return [
        h('div', { class: 'banner warn' }, `🎯 Pregunta de ${turnName}`),
        h('div', { class: 'qtext' }, c.q),
        h('div', { class: 'row', style: 'flex-wrap:nowrap' }, inp, h('button', { class: 'btn primary', onclick: () => inp.value.trim() && socket.emit('challenge:answer', { value: inp.value }) }, 'Responder')),
      ];
    }

    case 'challenge-review': {
      const cmp = h('div', { class: 'compare' },
        h('div', {}, h('small', {}, myTurn ? 'Tu respuesta' : `Respuesta de ${turnName}`), h('b', {}, c.ok)),
        h('div', {}, h('small', {}, myTurn ? `Respondió ${rival.name}` : 'Respondiste'), h('b', {}, c.given)));
      if (myTurn) return [h('div', { class: 'banner bad' }, `${rival.name} no coincidió con tu respuesta.`), h('div', { class: 'qtext' }, c.q), cmp, h('p', { class: 'pulse sub' }, `Esperando si acepta o reclama…`)];
      return [
        h('div', { class: 'banner bad' }, '❌ Según tu rival, le erraste'),
        h('div', { class: 'qtext' }, c.q),
        cmp,
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: () => socket.emit('challenge:accept') }, 'Acepto, la erré (pierdo 1 vida)'),
          s.judgeEnabled
            ? h('button', { class: 'btn primary', onclick: () => socket.emit('challenge:dispute') }, '🔎 Reclamar: que lo revise Google')
            : h('button', { class: 'btn primary', disabled: meP.disputesLeft <= 0, onclick: () => socket.emit('challenge:dispute') }, `⚖️ Reclamar: su respuesta está mal (${meP.disputesLeft})`),
        ),
        h('p', { class: 'hint' }, s.judgeEnabled
          ? 'Si reclamás, se busca en Google. Si tu rival tenía razón, perdés vos una vida. Si su respuesta estaba mal, la pierde él (y su próximo turno). Si la pregunta no es de fútbol o tiene más de una respuesta posible, también la pierde él.'
          : 'Si reclamás, tu rival decide: si reconoce el error pierde él una vida y su próximo turno; si no, se anula la pregunta.'),
      ];
    }

    case 'judging':
      return [
        h('div', { class: 'banner warn' }, `⚖️ ${myTurn ? rival.name + ' reclamó' : 'Reclamaste'}: revisando en Google…`),
        h('div', { class: 'qtext' }, c.q),
        h('div', { class: 'compare' },
          h('div', {}, h('small', {}, myTurn ? 'Tu respuesta' : `Respuesta de ${turnName}`), h('b', {}, c.ok)),
          h('div', {}, h('small', {}, myTurn ? `Respondió ${rival.name}` : 'Respondiste'), h('b', {}, c.given))),
        h('p', { class: 'pulse sub', style: 'text-align:center;font-size:22px' }, '🔎 Buscando en Google…'),
      ];

    case 'dispute': {
      const cmp = h('div', { class: 'compare' },
        h('div', {}, h('small', {}, myTurn ? 'Pusiste' : `Puso ${turnName}`), h('b', {}, c.ok)),
        h('div', {}, h('small', {}, myTurn ? `Respondió ${rival.name}` : 'Respondiste'), h('b', {}, c.given)));
      if (!myTurn) return [h('div', { class: 'banner warn' }, '⚖️ Reclamo enviado'), h('div', { class: 'qtext' }, c.q), cmp, h('p', { class: 'pulse sub' }, `${turnName} está decidiendo…`)];
      return [
        h('div', { class: 'banner warn' }, `⚖️ ${rival.name} dice que tu respuesta está mal`),
        h('div', { class: 'qtext' }, c.q),
        cmp,
        h('div', { class: 'row' },
          h('button', { class: 'btn danger', onclick: () => socket.emit('challenge:resolve', { admit: true }) }, 'Sí, me equivoqué (pierdo vida y turno)'),
          h('button', { class: 'btn', onclick: () => socket.emit('challenge:resolve', { admit: false }) }, 'Mi respuesta está bien (se anula)'),
        ),
        h('p', { class: 'hint' }, 'Jugá limpio 😉'),
      ];
    }

    case 'challenge-result': {
      const answererName = myTurn ? rival.name : 'Vos';
      const msgs = {
        correct: ['good', `✅ ${answererName} ${myTurn ? 'la sacó' : 'la sacaste'}. Nadie pierde vida.`],
        miss: ['bad', `❌ ${answererName} ${myTurn ? 'la erró' : 'la erraste'}: -1 vida.`],
        timeout: ['bad', `⏱️ ${answererName} no ${myTurn ? 'respondió' : 'respondiste'} a tiempo: -1 vida.`],
        'asker-wrong': ['bad', `🙃 ${myTurn ? 'Pusiste' : turnName + ' puso'} mal la respuesta: -1 vida y pierde el próximo turno.`],
        annulled: ['warn', '🤝 Pregunta anulada. Nadie pierde vida.'],
        invalid: ['bad', `🚫 ${!c.verdict?.esFutbol ? 'La pregunta no era de fútbol' : 'La pregunta tenía más de una respuesta posible'}: pierde una vida ${myTurn ? 'vos' : turnName}.`],
        'bad-claim': ['bad', `✅ Google le da la razón a ${myTurn ? 'vos' : turnName}: ${myTurn ? rival.name + ' reclamó' : 'reclamaste'} sin razón y ${myTurn ? 'pierde' : 'perdés'} una vida.`],
        'both-right': ['warn', '🤝 Según Google las dos respuestas valen. Nadie pierde vida.'],
      };
      if (c.resolution === 'asker-wrong' && c.verdict) msgs['asker-wrong'][1] = `🔎 Según Google ${myTurn ? 'pusiste' : turnName + ' puso'} mal la respuesta: -1 vida y pierde el próximo turno.`;
      let [cls, text] = msgs[c.resolution] || ['warn', ''];
      // verde si la vida la perdió el otro, rojo si la perdiste vos
      if (['bad-claim', 'invalid', 'asker-wrong'].includes(c.resolution) && c.verdict) {
        const loserIsAsker = c.resolution !== 'bad-claim';
        cls = loserIsAsker === myTurn ? 'bad' : 'good';
      }
      const v = c.verdict;
      return [h('div', { class: 'banner ' + cls }, text), h('div', { class: 'qtext' }, c.q),
        h('div', { class: 'compare' }, h('div', {}, h('small', {}, 'Respuesta del que preguntó'), h('b', {}, c.ok)), h('div', {}, h('small', {}, 'Respondió'), h('b', {}, c.given))),
        v ? h('div', { class: 'verdict' },
          h('div', {}, h('small', {}, '🔎 Según Google'), h('b', {}, v.respuestaCorrecta || '—')),
          v.explicacion ? h('p', {}, v.explicacion) : null,
          v.fuentes?.length ? h('div', { class: 'sources' }, 'Fuentes: ', ...v.fuentes.map((f) => h('a', { href: f.uri, target: '_blank', rel: 'noopener noreferrer' }, f.title))) : null,
        ) : null];
    }

    case 'over': {
      const won = s.winner === me;
      const iAsked = s.rematch.includes(me);
      const rivalAsked = s.rematch.includes(rivalIdx);
      return [h('div', { class: 'result' },
        h('div', { class: 'confetti' }, won ? '🏆' : '💀'),
        h('h1', {}, won ? '¡Ganaste!' : `Ganó ${s.players[s.winner]?.name ?? 'tu rival'}`),
        h('p', { class: 'sub' }, rivalAsked && !iAsked ? `${rival.name} quiere la revancha` : iAsked ? 'Esperando que tu rival acepte…' : ''),
        h('div', { class: 'row', style: 'justify-content:center' },
          rival?.connected !== false ? h('button', { class: 'btn primary', disabled: iAsked, onclick: () => socket.emit('game:rematch') }, '🔁 Revancha') : null,
          h('button', { class: 'btn ghost', onclick: () => socket.emit('room:leave') }, 'Salir'),
        ),
      )];
    }
  }
  return [];
}

// ---------- CREAR QUIZ ----------
function renderCreate() {
  const name = h('input', { maxlength: 50, placeholder: 'Ej: Copa Libertadores años 90' });
  const emoji = h('input', { maxlength: 8, placeholder: '⚽', style: 'width:80px;text-align:center' });
  const desc = h('input', { maxlength: 120, placeholder: 'De qué va (opcional)' });
  const list = h('div', { class: 'stack' });

  const addQ = (data = {}) => {
    const q = h('textarea', { rows: 2, maxlength: 200, placeholder: 'Pregunta', value: data.q || '' });
    const ok = h('input', { class: 'okin', maxlength: 80, placeholder: '✅ Respuesta correcta', value: data.ok || '' });
    const bad = [0, 1, 2].map((n) => h('input', { maxlength: 80, placeholder: `❌ Incorrecta ${n + 1}`, value: data.bad?.[n] || '' }));
    const box = h('div', { class: 'card qedit' },
      h('header', {}, h('b', {}, 'Pregunta'), h('button', { class: 'btn ghost', onclick: () => { box.remove(); renumber(); } }, 'Borrar')),
      q, h('div', { class: 'opts' }, ok, ...bad));
    box._get = () => ({ q: q.value, ok: ok.value, bad: bad.map((b) => b.value) });
    list.append(box);
    renumber();
  };
  const renumber = () => [...list.children].forEach((c, i) => (c.querySelector('header b').textContent = `Pregunta ${i + 1}`));

  const save = async () => {
    try {
      const { id } = await api('/api/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.value, emoji: emoji.value, desc: desc.value, author: myName(), questions: [...list.children].map((c) => c._get()) }),
      });
      catsCache = null;
      mount(h('div', { class: 'result card' },
        h('div', { class: 'confetti' }, '🎉'),
        h('h1', {}, 'Quiz creado'),
        h('p', { class: 'sub' }, 'Ya aparece en la página principal y lo podés elegir para jugar online.'),
        h('div', { class: 'row', style: 'justify-content:center' },
          h('a', { class: 'btn primary', href: '#/solo/' + encodeURIComponent(id) }, 'Jugarlo'),
          h('a', { class: 'btn ghost', href: '#/online?cat=' + encodeURIComponent(id) }, 'Desafiar a alguien'),
          h('a', { class: 'btn ghost', href: '#/' }, 'Volver'))));
    } catch (e) { toast(e.message); }
  };

  mount(
    h('h1', {}, 'Crear quiz'),
    h('p', { class: 'sub' }, 'Mínimo 3 preguntas, cada una con la correcta y 3 incorrectas. Queda público para que lo juegue cualquiera.'),
    h('div', { class: 'card stack', style: 'margin-bottom:14px' },
      h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('label', { class: 'f' }, 'Emoji', emoji), h('label', { class: 'f', style: 'flex:1' }, 'Nombre del quiz', name)),
      h('label', { class: 'f' }, 'Descripción', desc)),
    list,
    h('div', { class: 'row', style: 'margin-top:14px' },
      h('button', { class: 'btn', onclick: () => addQ() }, '+ Agregar pregunta'),
      h('button', { class: 'btn primary', onclick: save }, 'Guardar quiz')),
  );
  addQ(); addQ(); addQ();
}

render();
