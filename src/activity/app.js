// Activity de vérification CoreLab : consentement → puzzle → vérifié.
import { DiscordSDK, RPCCloseCodes } from './sdk.js';

const T = {
  fr: {
    title: 'Vérification', steps: ['Accord', 'Défi', 'Vérifié'], loading: 'Chargement…',
    consent: 'Ce serveur demande une vérification avant de te donner l’accès.',
    data: 'CoreLab reçoit ton identifiant, ton pseudo et ton avatar Discord, ainsi que le mouvement du curseur pendant le puzzle. Le staff voit uniquement le résultat.',
    agree: 'J’accepte et je continue', refuse: 'Refuser', refused: 'Vérification annulée. Tu peux la relancer avec le bouton du salon.',
    drag: 'Fais glisser la pièce dans le trou.', slide: 'Glisse pour placer la pièce', other: 'Autre puzzle',
    time: 'Temps restant', wrong: 'Raté, essais restants', checking: 'Vérification en cours…',
    done: 'Vérification terminée', rules: 'Lire le règlement', close: 'Fermer',
    none: 'Aucune vérification en attente. Clique sur « Me vérifier » dans le salon.',
    expired: 'Vérification terminée sans succès (temps écoulé ou essais épuisés).', error: 'Une erreur est survenue. Ferme puis réessaie.'
  },
  en: {
    title: 'Verification', steps: ['Consent', 'Challenge', 'Verified'], loading: 'Loading…',
    consent: 'This server requires a verification before giving you access.',
    data: 'CoreLab receives your Discord ID, username and avatar, plus the slider movement during the puzzle. Staff only see the result.',
    agree: 'I agree and continue', refuse: 'Refuse', refused: 'Verification cancelled. You can restart it with the button in the channel.',
    drag: 'Drag the piece into the hole.', slide: 'Slide to place the piece', other: 'Another puzzle',
    time: 'Time left', wrong: 'Missed, attempts left', checking: 'Verifying…',
    done: 'Verification complete', rules: 'Read the rules', close: 'Close',
    none: 'No pending verification. Click the verify button in the channel.',
    expired: 'Verification failed (time is up or no attempts left).', error: 'Something went wrong. Close and try again.'
  }
};
let t = T[navigator.language.startsWith('fr') ? 'fr' : 'en'];
let sdk, session, timer;

const $ = id => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}
function show(step, ...nodes) {
  clearInterval(timer);
  [...$('steps').children].forEach((li, i) => {
    li.textContent = t.steps[i];
    li.className = i < step || step === 2 ? 'ok' : i === step ? 'on' : '';
  });
  $('view').replaceChildren(...nodes);
}
const message = (text, step = 0) => show(step, el('p', { textContent: text }));

async function api(path, body) {
  const r = await fetch('api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session } : {}) },
    body: JSON.stringify(body || {})
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'server'), { code: data.error });
  return data;
}
function fail(e) {
  console.error(e);
  message(e.code === 'no_pending' ? t.none : t.error);
}

function consent() {
  show(0,
    el('p', { textContent: t.consent }),
    el('p', { className: 'small', textContent: t.data }),
    el('button', { textContent: t.agree, onclick: start }),
    el('button', { className: 'ghost', textContent: t.refuse, onclick: () => message(t.refused) }));
}

async function start() {
  message(t.loading, 1);
  try {
    const { code } = await sdk.commands.authorize({ client_id: sdk.clientId, response_type: 'code', prompt: 'none', scope: ['identify'] });
    const r = await api('token', { code, guildId: sdk.guildId });
    session = r.session;
    $('server').textContent = r.guildName;
    await puzzle();
  } catch (e) { fail(e); }
}

async function puzzle(notice) {
  let p;
  try { p = await api('puzzle'); } catch (e) { return fail(e); }
  const piece = el('img', { src: p.piece, alt: '' });
  piece.style.cssText = `left:0;top:${p.y}px`;
  const knob = el('div', { className: 'knob', textContent: '→' });
  const label = el('span', { textContent: t.slide });
  const left = el('p', { className: 'small' });
  const max = p.width - p.size;
  let x = 0, from = null, trail = [], t0 = 0;
  knob.onpointerdown = e => { from = e.clientX - x; t0 = performance.now(); trail = []; knob.setPointerCapture(e.pointerId); label.textContent = ''; };
  knob.onpointermove = e => {
    if (from === null) return;
    // Le puzzle peut être mis à l'échelle par Discord : le curseur et la pièce restent dans le même repère.
    x = Math.max(0, Math.min(max, e.clientX - from));
    piece.style.left = x + 'px';
    knob.style.left = (x / max) * (p.width - knob.offsetWidth) + 'px';
    if (trail.length < 200) trail.push([Math.round(x), Math.round(performance.now() - t0)]);
  };
  knob.onpointercancel = () => { from = null; };
  knob.onpointerup = async () => {
    if (from === null) return;
    from = null;
    if (x < 5) return;
    message(t.checking, 2);
    try {
      const r = await api('solve', { x: Math.round(x), trail });
      if (r.ok) return success(r);
      if (r.over) return message(t.expired, 1);
      puzzle(`${t.wrong} : ${r.attempts}`);
    } catch (e) { fail(e); }
  };
  show(1,
    el('p', { textContent: t.drag }),
    ...(notice ? [el('p', { className: 'err', textContent: notice })] : []),
    el('div', { className: 'stage' }, el('img', { src: p.background, alt: '' }), piece),
    el('div', { className: 'track' }, label, knob),
    left,
    el('button', { className: 'ghost', textContent: t.other, onclick: () => puzzle() }));
  const end = Date.now() + p.remaining * 1000;
  const tick = () => {
    const s = Math.max(0, Math.round((end - Date.now()) / 1000));
    left.textContent = `${t.time} : ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (!s) message(t.expired, 1);
  };
  tick();
  timer = setInterval(tick, 1000);
}

function success(r) {
  const close = () => sdk.close(RPCCloseCodes.CLOSE_NORMAL, 'verified');
  show(2,
    ...(r.card ? [el('img', { className: 'card', src: r.card, alt: '' })] : []),
    el('p', { textContent: t.done }),
    ...(r.rulesUrl ? [el('button', { textContent: t.rules, onclick: async () => { await sdk.commands.openExternalLink({ url: r.rulesUrl }).catch(() => {}); close(); } })] : []),
    el('button', { className: 'ghost', textContent: t.close, onclick: close }));
  setTimeout(close, 10000);
}

(async () => {
  try {
    const { clientId } = await (await fetch('api/config')).json();
    sdk = new DiscordSDK(clientId);
    await sdk.ready();
    $('title').textContent = t.title;
    consent();
  } catch (e) { fail(e); }
})();
