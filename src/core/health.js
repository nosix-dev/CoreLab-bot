// src/core/health.js — mesures réelles pour la page de statut (API, tâches de fond, alertes, base de données).
const http = require('http');

let lastBeat = 0;
let apiOk;
let social = { ok: 0, fail: 0 };
let socialState;

const beat = () => { lastBeat = Date.now(); };
const reportSocial = (ok) => { social[ok ? 'ok' : 'fail']++; };

// L'API répond-elle vraiment ? (requête locale sur /statut)
function pingApi() {
  const req = http.get({ host: '127.0.0.1', port: process.env.PORT || 10000, path: '/statut', timeout: 5000 }, (res) => {
    apiOk = res.statusCode === 200;
    res.resume();
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => { apiOk = false; });
}

// Temps d'une vraie écriture SQLite, en ms
function dbLatency() {
  try {
    const kv = require('./db');
    const t = process.hrtime.bigint();
    kv.ecrireBrut('health/ping', String(Date.now()));
    return Math.round(Number(process.hrtime.bigint() - t) / 1e5) / 10;
  } catch { return null; }
}

// État de la minute écoulée (undefined = pas encore mesuré)
function snapshot() {
  if (social.ok + social.fail > 0) socialState = social.ok > 0;
  social = { ok: 0, fail: 0 };
  const out = { api: apiOk, tasks: lastBeat ? Date.now() - lastBeat < 2 * 60 * 1000 : undefined, social: socialState };
  pingApi();
  return out;
}

module.exports = { beat, reportSocial, dbLatency, snapshot };
