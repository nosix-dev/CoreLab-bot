// src/core/captchaActivity.js : serveur de l'Activity de vérification (puzzle à glisser), sous /activity.
// Le portail développeur Discord doit mapper "/" vers <hôte du bot>/activity.
// La position à trouver ne quitte jamais le serveur ; l'identité vient d'OAuth2 (scope identify).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const DIR = path.join(__dirname, '..', 'activity');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/sdk.js': ['sdk.js', 'text/javascript; charset=utf-8']
};
const W = 320, H = 180, S = 48;
const TOLERANCE = { easy: 8, standard: 5, hard: 3 };
const SESSION_MS = 2 * 3600 * 1000;
const sessions = new Map(); // jeton -> { guildId, userId, user, puzzle, count, expires }

const clientId = () => {
  const id = (process.env.DISCORD_CLIENT_ID || '').trim();
  return /^\d{17,20}$/.test(id) ? id : '1403513450273177772';
};
const isAvailable = () => Boolean((process.env.DISCORD_CLIENT_SECRET || '').trim());
const rand = (min, max) => crypto.randomInt(min, max + 1);

function makePuzzle(difficulty) {
  const bg = createCanvas(W, H), g = bg.getContext('2d');
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, `hsl(${rand(0, 359)},45%,22%)`);
  grad.addColorStop(1, `hsl(${rand(0, 359)},55%,38%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 45; i++) {
    g.fillStyle = `hsla(${rand(0, 359)},70%,${rand(35, 70)}%,.45)`;
    g.beginPath();
    if (i % 2) g.arc(rand(0, W), rand(0, H), rand(6, 30), 0, Math.PI * 2);
    else g.rect(rand(0, W), rand(0, H), rand(10, 50), rand(10, 50));
    g.fill();
  }
  const x = rand(90, W - S - 8), y = rand(8, H - S - 8);
  const piece = createCanvas(S, S), pg = piece.getContext('2d');
  pg.drawImage(bg, x, y, S, S, 0, 0, S, S);
  pg.strokeStyle = '#fff';
  pg.lineWidth = 2;
  pg.strokeRect(1, 1, S - 2, S - 2);
  const hole = (hx, hy) => {
    g.fillStyle = 'rgba(0,0,0,.68)';
    g.fillRect(hx, hy, S, S);
    g.strokeStyle = 'rgba(255,255,255,.55)';
    g.strokeRect(hx + .5, hy + .5, S - 1, S - 1);
  };
  hole(x, y);
  // Difficile : un second trou leurre, à une autre hauteur.
  if (difficulty === 'hard') hole(rand(60, W - S - 8), y < (H - S) / 2 ? H - S - 4 : 4);
  return { x, y, background: bg.toDataURL('image/png'), piece: piece.toDataURL('image/png') };
}

// Un glissement humain produit plusieurs points étalés dans le temps. Filtre simple contre les scripts naïfs.
function plausibleTrail(trail, x) {
  if (!Array.isArray(trail) || trail.length < 5 || trail.length > 200) return false;
  if (!trail.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) return false;
  const first = trail[0], last = trail[trail.length - 1];
  return last[1] - first[1] >= 150 && Math.abs(last[0] - x) <= 3;
}

async function welcomeCard(guild, user) {
  try {
    const c = createCanvas(640, 220), g = c.getContext('2d');
    // Style commun à toutes les cartes du bot : fond #0e0f12, carte #16171b, bordure #2a2c32, accent bleu
    const rr = (x, y, w, h, r) => {
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    };
    g.fillStyle = '#0e0f12';
    g.fillRect(0, 0, 640, 220);
    rr(8, 8, 624, 204, 18);
    g.fillStyle = '#16171b';
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#2a2c32';
    g.stroke();
    const hash = user.avatar ? `avatars/${user.id}/${user.avatar}.png?size=256` : `embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
    const res = await fetch(`https://cdn.discordapp.com/${hash}`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
    if (res?.ok) {
      const img = await loadImage(Buffer.from(await res.arrayBuffer()));
      g.save();
      rr(40, 40, 140, 140, 28);
      g.clip();
      g.drawImage(img, 40, 40, 140, 140);
      g.restore();
      rr(40, 40, 140, 140, 28);
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(36,110,255,0.45)';
      g.stroke();
    }
    const text = (s, y, size, color) => {
      g.fillStyle = color;
      g.font = `bold ${size}px Inter, sans-serif`;
      g.fillText(String(s).slice(0, 40), 210, y, 400);
    };
    text(`BIENVENUE SUR ${guild.name.toUpperCase()}`, 82, 20, '#bed2ff');
    text(user.global_name || user.username, 128, 38, '#f4f5f7');
    text(`Membre n° ${guild.memberCount}`, 164, 20, '#80848e');
    return c.toDataURL('image/png');
  } catch (e) {
    console.error('[Captcha] carte de bienvenue :', e.message);
    return null;
  }
}

function readBody(req) {
  return new Promise((ok, ko) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 20000) { ko(new Error('trop gros')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { ko(e); } });
    req.on('error', ko);
  });
}

async function discordUser(code) {
  const r = await fetch('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(), client_secret: process.env.DISCORD_CLIENT_SECRET.trim(), grant_type: 'authorization_code', code }),
    signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) return null;
  const { access_token } = await r.json();
  const me = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(10000) });
  return me.ok ? me.json() : null;
}

// verif : { getPending(guildId, userId), succeed(guild, userId), miss(guild, userId) }, fourni par protection.js
async function route(req, res, client, p, verif) {
  const J = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  if (req.method === 'GET' && FILES[p]) {
    const [file, type] = FILES[p];
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    return res.end(fs.readFileSync(path.join(DIR, file)));
  }
  if (req.method === 'GET' && p === '/api/config') return J(200, { clientId: clientId() });
  if (req.method !== 'POST') return J(404, { error: 'not_found' });
  if (!isAvailable()) return J(503, { error: 'not_configured' });
  let body;
  try { body = await readBody(req); } catch { return J(400, { error: 'invalid' }); }
  verif = verif || require('../handlers/protection').captchaActivityBridge;

  if (p === '/api/token') {
    const guild = client.guilds.cache.get(String(body.guildId || ''));
    if (!guild || typeof body.code !== 'string') return J(400, { error: 'invalid' });
    const user = await discordUser(body.code);
    if (!user?.id) return J(401, { error: 'auth' });
    if (!verif.getPending(guild.id, user.id)) return J(409, { error: 'no_pending' });
    for (const [k, s] of sessions) if (s.expires < Date.now() || (s.userId === user.id && s.guildId === guild.id)) sessions.delete(k);
    const session = crypto.randomBytes(24).toString('hex');
    sessions.set(session, { guildId: guild.id, userId: user.id, user, puzzle: null, count: 0, expires: Date.now() + SESSION_MS });
    return J(200, { session, guildName: guild.name });
  }

  const s = sessions.get((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  if (!s || s.expires < Date.now()) return J(401, { error: 'auth' });
  const guild = client.guilds.cache.get(s.guildId);
  const entry = guild && verif.getPending(s.guildId, s.userId);
  if (!entry) return J(409, { error: 'no_pending' });

  if (p === '/api/puzzle') {
    if (++s.count > 40) return J(429, { error: 'rate_limited' });
    s.puzzle = makePuzzle(entry.difficulty);
    const { y, background, piece } = s.puzzle;
    return J(200, { y, background, piece, width: W, size: S, remaining: Math.max(0, Math.round((entry.expiresAt - Date.now()) / 1000)) });
  }
  if (p === '/api/solve') {
    const puzzle = s.puzzle;
    if (!puzzle) return J(409, { error: 'no_puzzle' });
    s.puzzle = null; // un puzzle ne sert qu'une fois
    const x = Number(body.x);
    const ok = Number.isFinite(x) && Math.abs(x - puzzle.x) <= (TOLERANCE[entry.difficulty] || TOLERANCE.standard) && plausibleTrail(body.trail, x);
    if (!ok) {
      const attempts = await verif.miss(guild, s.userId);
      return J(200, { ok: false, attempts, over: attempts <= 0 });
    }
    const done = await verif.succeed(guild, s.userId);
    if (!done) return J(500, { error: 'roles' });
    const rules = guild.rulesChannelId || verif.rulesChannelId?.(guild.id);
    return J(200, { ok: true, card: await welcomeCard(guild, s.user), rulesUrl: rules ? `https://discord.com/channels/${guild.id}/${rules}` : null });
  }
  return J(404, { error: 'not_found' });
}

// Retourne true si la requête concerne /activity (elle est alors traitée ici)
function handle(req, res, { client, verif }) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname !== '/activity' && !pathname.startsWith('/activity/')) return false;
  route(req, res, client, pathname.slice('/activity'.length) || '/', verif).catch(e => {
    console.error('[Captcha] activity :', e.message);
    if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"server"}'); }
  });
  return true;
}

module.exports = { handle, isAvailable, makePuzzle, plausibleTrail };
