'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Bannière automatique des annonces `update.json` (image en bas du message).
//  generateUpdateBanner(data) → Buffer PNG
//
// Même style que TOUTES les cartes du bot (tuile d'icône + bandeau, fond plat sombre,
// accent bleu) : moteur de cartes de handlers/logCardImage.js.
//
// Tout est déduit de update.json, rien à fournir :
//  • titre / sous-titre : « Mise à jour » + titre nettoyé de `titre`
//  • heure (haut droite) : date
//  • infos : version + nombre de changements
//  • texte : `banniere.accroche`, sinon 1re phrase de `intro`, sinon le nom des sections
//  • pastilles : `banniere.commandes`, sinon les /commandes citées
//  • pied : `pied`
// Facultatif : "banniere": { "titre": "", "accroche": "Simple. Pour tous.", "commandes": ["/xxx"] }
// (l'ancienne clé "banner": { ligne1, ligne2, commandes } fonctionne toujours)
// ─────────────────────────────────────────────────────────────────────────

const MOIS = ['JAN.', 'FÉV.', 'MARS', 'AVR.', 'MAI', 'JUIN', 'JUIL.', 'AOÛT', 'SEPT.', 'OCT.', 'NOV.', 'DÉC.'];

// ── Utilitaires texte ────────────────────────────────────────────────────

function nettoyer(s) {
  return String(s ?? '')
    .replace(/:[a-z0-9_+-]+:/gi, ' ')
    .replace(/<a?:\w+:\d+>/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/^\s*\[(?:\+|-|~|i|!)\]\s*/, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/\\n|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// « 📌 Mise a jour 5.5.42 — Interserveur : comment ça marche (5.5.42) » → « Interserveur : comment ça marche »
function titreNettoye(data) {
  let t = nettoyer(data.titre)
    .replace(/^\s*mise\s+[àa]\s+jour\s+v?[\d.]+\s*[—–:-]*\s*/i, '')
    .replace(/\s*\(\s*v?[\d.]+\s*\)\s*$/, '')
    .trim();
  if (!t) t = 'Mise à jour';
  return t;
}

// Deux lignes : coupe sur « : » / « — », sinon équilibre les mots
function deuxLignes(titre) {
  const m = titre.match(/^(.+?)\s*[:—–]\s*(.+)$/);
  if (m) return [m[1].trim(), m[2].trim()];
  const mots = titre.split(' ');
  if (mots.length < 2) return [titre, ''];
  let meilleur = 1, ecart = Infinity;
  for (let i = 1; i < mots.length; i++) {
    const e = Math.abs(mots.slice(0, i).join(' ').length - mots.slice(i).join(' ').length);
    if (e < ecart) { ecart = e; meilleur = i; }
  }
  return [mots.slice(0, meilleur).join(' '), mots.slice(meilleur).join(' ')];
}

function sections(data) {
  const m = data.modifications ?? data.changes;
  if (Array.isArray(m)) return [{ nom: '', items: m }];
  if (m && typeof m === 'object') {
    return Object.entries(m).map(([nom, items]) => ({ nom: nettoyer(nom), items: Array.isArray(items) ? items : [items] }));
  }
  return [];
}

function commandes(data, cfg) {
  if (Array.isArray(cfg.commandes) && cfg.commandes.length) return cfg.commandes.map(String).slice(0, 3);
  const texte = JSON.stringify(data.modifications ?? data.changes ?? '') + ' ' + String(data.intro || '');
  const sans = texte.replace(/https?:\/\/\S+/g, ' ').replace(/\\n/g, ' ');
  const trouvees = [...new Set((sans.match(/(?<![\w/:.])\/[a-z][\w-]{1,30}(?![\w/-])/gi) || []).map(c => c.toLowerCase()))];
  return trouvees.slice(0, 3);
}

function dateFr(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return `${parseInt(m[3], 10)} ${MOIS[parseInt(m[2], 10) - 1] || ''} ${m[1]}`.trim();
}

// Pré-charge l'emoji de la tuile (le rendu est synchrone : sans cache, la tuile resterait vide)
function prechargerEmojis() {
  try { return require('./cardEmoji').preloadEmojis(['🔄']).catch(() => { }); } catch { return Promise.resolve(); }
}
prechargerEmojis();

function generateUpdateBanner(data) {
  const cfg = (data.banniere && typeof data.banniere === 'object' ? data.banniere : null)
    || (data.banner && typeof data.banner === 'object' ? data.banner : {});
  const version = String(data.version ?? '').trim();

  let titre = nettoyer(cfg.titre || cfg.ligne1) || titreNettoye(data);
  const l2 = nettoyer(cfg.sousTitre || cfg.ligne2);
  if (l2) titre = `${titre} ${l2}`;

  const intro = nettoyer(data.intro);
  const secs = sections(data);
  let accroche = '';
  if (cfg.accroche) accroche = Array.isArray(cfg.accroche) ? cfg.accroche.map(nettoyer).join(' ') : nettoyer(cfg.accroche);
  else if (intro) accroche = intro;
  else accroche = secs.map(s => s.nom).filter(Boolean).join(' · ');

  const total = secs.reduce((n, s) => n + s.items.length, 0);
  const blocks = [];
  if (version) blocks.push({ label: 'Version', value: version });
  if (total) blocks.push({ label: 'Changements', value: String(total) });

  return require('../handlers/logCardImage').generateLogCard({
    theme: 'green',
    logStyle: 'tuile',
    title: '🔄 Mise à jour',
    sub: titre,
    time: dateFr(data.date) || undefined,
    blocks,
    quotes: accroche ? [{ label: 'Nouveautés', text: accroche, maxLines: 4 }] : [],
    pills: commandes(data, cfg).map(c => ({ text: c, tone: 'accent' })),
    footerLeft: nettoyer(data.pied) || nettoyer(data.nom) || 'CoreLab'
  });
}

module.exports = { generateUpdateBanner, prechargerEmojis, titreNettoye, deuxLignes };
