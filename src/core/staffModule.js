'use strict';
// Module Staff du dashboard : fiches, grades, équipes, hiérarchie, validations, journal, réglages.
// Routes : /api/guilds/:id/staff[...] (branchées dans webDashboard.js).
// Données : staff.json (par serveur). Activité réelle : journal d'audit (auditJournal) + stats messages/vocal (activity_user).
const { chargerDonnees, sauvegarderDonnees } = require('./data');
const audit = require('./auditJournal');

const FICHIER = 'staff.json';
const donnees = chargerDonnees(FICHIER, {});
const sauver = () => sauvegarderDonnees(FICHIER, donnees);

const PERMS = ['manage_members', 'manage_ranks', 'manage_teams', 'import', 'manage_perms', 'approve', 'view_notes', 'view_journal', 'manage_settings', 'announce'];
const PERMS_INFO = {
  manage_members: ['Gérer les membres', 'Équipe'], manage_ranks: ['Gérer les grades', 'Équipe'], manage_teams: ['Gérer les équipes', 'Équipe'],
  import: ['Importer le staff', 'Équipe'], announce: ['Gérer les annonces d’équipe', 'Équipe'],
  manage_perms: ['Gérer les permissions', 'Sécurité'], approve: ['Valider les demandes sensibles', 'Sécurité'],
  view_notes: ['Voir les notes confidentielles', 'Sécurité'], view_journal: ['Voir le journal', 'Sécurité'], manage_settings: ['Régler le module', 'Sécurité'],
};
const MAX_JOURNAL = 1000;
const uid = () => Math.random().toString(36).slice(2, 10);
const txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const hex = v => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v) : '#99aab5');

function G(guildId) {
  const g = (donnees[guildId] = donnees[guildId] || {});
  if (g.enabled === undefined) g.enabled = true;
  g.ranks = g.ranks || []; g.teams = g.teams || []; g.members = g.members || {};
  g.requests = g.requests || []; g.journal = g.journal || [];
  g.settings = g.settings || { approval: false, autoRoles: true, announceChannelId: null, staffRoleId: null, announce: { join: false, promo: false, leave: false } };
  g.settings.announce = g.settings.announce || {};
  return g;
}
const err = code => { const e = new Error(code); e.code = code; return e; };

/* ---------- Droits ---------- */
const rankIdx = (g, id) => { const i = g.ranks.findIndex(r => r.id === id); return i < 0 ? 999 : i; };
function permsDe(g, rec) {
  if (!rec || rec.status !== 'active') return new Set();
  const r = g.ranks.find(x => x.id === rec.rankId);
  const s = new Set(r ? r.permissions : []);
  (rec.permsAdd || []).forEach(k => s.add(k));
  (rec.permsRemove || []).forEach(k => s.delete(k));
  return s;
}
function contexte(guild, g, sess) {
  const mb = guild.members.cache.get(sess.user.id);
  const plein = guild.ownerId === sess.user.id || !!mb?.permissions.has('Administrator')
    || !Object.values(g.members).some(m => m.status === 'active'); // amorçage : aucun staff encore enregistré
  const rec = g.members[sess.user.id];
  const mesPerms = permsDe(g, rec);
  return {
    id: sess.user.id, nom: sess.user.username, plein, rec, mesPerms,
    peut: k => plein || mesPerms.has(k),
    idx: plein ? -1 : rankIdx(g, rec && rec.rankId),
  };
}
function exigerPerm(c, k) { if (!c.peut(k)) throw err('forbidden_perm'); }
function exigerSurRang(c, g, rankId) { if (!c.plein && rankIdx(g, rankId) <= c.idx) throw err('forbidden_rank'); }

/* ---------- Discord ---------- */
async function membreDiscord(guild, id) {
  return guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
}
function problemeRole(guild, roleId) {
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'Rôle supprimé.';
  const moi = guild.members.me;
  if (!moi || role.managed || role.position >= moi.roles.highest.position) return `Le rôle @${role.name} est au-dessus du rôle de CoreLab.`;
  return null;
}
function rolesVoulus(g, rec) {
  const veut = new Set();
  if (rec && rec.status === 'active') {
    const r = g.ranks.find(x => x.id === rec.rankId);
    if (r && r.roleId) veut.add(r.roleId);
    (rec.teamIds || []).forEach(t => { const eq = g.teams.find(x => x.id === t); if (eq && eq.roleId) veut.add(eq.roleId); });
    if (g.settings.staffRoleId) veut.add(g.settings.staffRoleId);
  }
  return veut;
}
/** Un rôle n'est plus géré (grade/équipe modifié ou supprimé) : on le retire à ceux qui ne le méritent plus. */
async function retirerAncienRole(guild, g, roleId, membres) {
  if (!roleId || g.enabled === false || g.settings.autoRoles === false) return;
  for (const rec of membres) {
    if (rolesVoulus(g, rec).has(roleId)) continue;
    const mb = await membreDiscord(guild, rec.id);
    if (!mb || !mb.roles.cache.has(roleId) || problemeRole(guild, roleId)) continue;
    await mb.roles.remove(roleId, 'Staff CoreLab : rôle plus géré').catch(() => {});
  }
}
async function synchroniserRoles(guild, g, rec, { retirerTout = false } = {}) {
  rec.issues = [];
  if (g.settings.autoRoles === false || g.enabled === false) return;
  const mb = await membreDiscord(guild, rec.id);
  if (!mb) { rec.issues.push('Membre introuvable sur le serveur.'); return; }
  const geres = new Set([...g.ranks.map(r => r.roleId), ...g.teams.map(t => t.roleId), g.settings.staffRoleId].filter(Boolean));
  const veut = retirerTout ? new Set() : rolesVoulus(g, rec);
  for (const id of geres) {
    const a = mb.roles.cache.has(id), doit = veut.has(id);
    if (a === doit) continue;
    const p = problemeRole(guild, id);
    if (p) { rec.issues.push(p); continue; }
    await (doit ? mb.roles.add(id, 'Staff CoreLab') : mb.roles.remove(id, 'Staff CoreLab')).catch(() => rec.issues.push(`Impossible de ${doit ? 'donner' : 'retirer'} @${guild.roles.cache.get(id)?.name || id}.`));
  }
}
function annoncer(guild, g, genre, texte) {
  const s = g.settings;
  if (g.enabled === false) return;
  if (!s.announceChannelId || !s.announce || !s.announce[genre]) return;
  const ch = guild.channels.cache.get(s.announceChannelId);
  if (ch && ch.isTextBased()) ch.send({ content: texte, allowedMentions: { parse: [] } }).catch(() => {});
}

/* ---------- Journal et chronologie ---------- */
function journaliser(g, c, titre, description, cibleId) {
  g.journal.unshift({ id: uid(), ts: Date.now(), title: titre, description, actor: { id: c.id, name: c.nom }, targetId: cibleId || null });
  if (g.journal.length > MAX_JOURNAL) g.journal.length = MAX_JOURNAL;
}
function chrono(rec, texte, c) { rec.timeline = rec.timeline || []; rec.timeline.unshift({ ts: Date.now(), text: texte, actor: c ? c.nom : null }); rec.timeline.length = Math.min(rec.timeline.length, 100); }

/* ---------- Activité réelle ---------- */
function jourParis(ts) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts)); }
function statsActivite(guildId, userId, jours = 30) {
  try {
    const bd = require('./db').bd();
    const depuis = jourParis(Date.now() - jours * 86400000);
    const r = bd.prepare('SELECT COALESCE(SUM(messages),0) AS m, COALESCE(SUM(voice),0) AS v, MAX(day) AS d FROM activity_user WHERE guild_id = ? AND user_id = ? AND day >= ?').get(guildId, userId, depuis);
    return { messages: r.m || 0, voiceMinutes: Math.round(r.v || 0), lastDay: r.d || null, days: jours };
  } catch { return null; }
}
function evenementsReels(guildId, userId) {
  const lib = e => `${e.action || e.type || 'Action'}${e.targetLabel ? ' : ' + e.targetLabel : ''}`;
  const faits = audit.lister(guildId, { actorId: userId, jours: 30 }).slice(0, 10).map(e => ({ ts: e.ts, text: lib(e), real: true }));
  const subis = audit.lister(guildId, { targetId: userId, jours: 30 }).slice(0, 5).map(e => ({ ts: e.ts, text: `${lib(e)}${e.actorTag ? ' (par ' + e.actorTag + ')' : ''}`, real: true }));
  return faits.concat(subis);
}

/* ---------- Détection automatique du staff depuis les rôles Discord ---------- */
const NOM_STAFF = /(admin|mod[eé]r|\bmodo?\b|staff|support|helper|owner|fondateur|responsable|g[ée]rant|[ée]quipe|anim|ticket)/i;
const PERMS_STAFF = ['Administrator', 'ManageGuild', 'ModerateMembers', 'KickMembers', 'BanMembers', 'ManageMessages', 'ManageRoles', 'ManageChannels'];
function rolesStaff(guild) {
  return [...guild.roles.cache.values()]
    .filter(r => r.id !== guild.id && !r.managed && (NOM_STAFF.test(r.name) || PERMS_STAFF.some(k => r.permissions.has(k))))
    .sort((a, b) => b.position - a.position);
}
async function detecter(guild, g, { pending = false } = {}) {
  const bot = { id: 'bot', nom: 'CoreLab' };
  await guild.members.fetch().catch(() => {});
  let ranks = 0, membres = 0;
  for (const role of rolesStaff(guild)) {
    if (!g.ranks.some(r => r.roleId === role.id)) {
      g.ranks.push({ id: uid(), name: txt(role.name, 40), color: hex(role.hexColor), icon: '', roleId: role.id, permissions: [] });
      ranks++;
    }
  }
  // grades du plus haut au plus bas selon la hiérarchie des rôles Discord (uniquement ceux créés automatiquement)
  g.ranks.sort((a, b) => {
    const pa = guild.roles.cache.get(a.roleId), pb = guild.roles.cache.get(b.roleId);
    return (pb ? pb.position : -1) - (pa ? pa.position : -1);
  });
  for (const rank of g.ranks) {
    const role = rank.roleId && guild.roles.cache.get(rank.roleId); if (!role) continue;
    for (const mb of role.members.values()) {
      if (mb.user.bot) continue;
      const ex = g.members[mb.id];
      if (ex && ex.status !== 'left') {
        if (!ex.rankId || rankIdx(g, rank.id) < rankIdx(g, ex.rankId)) ex.rankId = rank.id;
        continue;
      }
      const rec = { id: mb.id, name: mb.displayName, rankId: rank.id, status: pending ? 'pending' : 'active', joinedAt: Date.now(), teamIds: [], timeline: [] };
      g.members[mb.id] = rec;
      chrono(rec, pending ? 'Fiche importée depuis les rôles Discord — à valider' : 'Détecté depuis les rôles Discord', null);
      membres++;
    }
  }
  if (ranks || membres) journaliser(g, bot, 'Import', `${ranks} grade(s) et ${membres} membre(s) détectés depuis les rôles Discord`);
  return { ranks, membres };
}

/* ---------- Lecture ---------- */
async function construire(guild, g, c) {
  const membres = [];
  for (const rec of Object.values(g.members)) {
    const mb = await membreDiscord(guild, rec.id);
    const tl = (rec.timeline || []).concat(evenementsReels(guild.id, rec.id)).sort((a, b) => b.ts - a.ts).slice(0, 40);
    membres.push({
      id: rec.id, name: mb ? mb.displayName : (rec.name || rec.id),
      avatar: mb ? mb.displayAvatarURL({ extension: 'png', size: 64 }) : '',
      inServer: !!mb, rankId: rec.rankId || null, managerId: rec.managerId || null, teamIds: rec.teamIds || [],
      skills: rec.skills || [], bio: rec.bio || '', note: c.peut('view_notes') ? (rec.note || '') : '', status: rec.status,
      joinedAt: rec.joinedAt || null, permsAdd: rec.permsAdd || [], permsRemove: rec.permsRemove || [],
      timeline: tl, issues: rec.issues || [], stats: statsActivite(guild.id, rec.id),
    });
  }
  const ids = new Set(membres.map(m => m.id));
  const nom = Object.fromEntries(membres.map(m => [m.id, m.name]));
  const validations = [];
  for (const m of membres) if (m.status === 'pending') validations.push({ id: 'm:' + m.id, title: `Valider la fiche de ${m.name}`, summary: 'Fiche importée, sans aucun droit tant qu’elle n’est pas validée.', ts: g.members[m.id].joinedAt, member: m.id });
  for (const r of g.requests) validations.push({ id: r.id, title: r.title, summary: r.summary, by: r.byName, ts: r.ts, member: r.memberId || null });
  const activity = !c.peut('view_journal') ? [] : g.journal.filter(j => !j.targetId || ids.has(j.targetId)).slice(0, 8)
    .map(j => ({ n: nom[j.targetId] || j.actor.name, t: `${j.title} : ${j.description}`, ts: j.ts, id: j.targetId || null }));
  const reels = [];
  for (const m of membres) audit.lister(guild.id, { actorId: m.id, jours: 14 }).slice(0, 4).forEach(e => reels.push({ n: m.name, t: `${e.action || e.type}${e.targetLabel ? ' : ' + e.targetLabel : ''}`, ts: e.ts, id: m.id }));
  const activite = activity.concat(reels).sort((a, b) => b.ts - a.ts).slice(0, 8);
  return {
    enabled: g.enabled, perms: PERMS.map(k => ({ key: k, label: PERMS_INFO[k][0], group: PERMS_INFO[k][1] })), ranks: g.ranks, teams: g.teams,
    members: membres, validations, issues: [], activity: activite, settings: g.settings,
  };
}

/* ---------- Opérations (aussi utilisées par les validations) ---------- */
function nettoyerPerms(l) { return [...new Set((Array.isArray(l) ? l : []).filter(k => PERMS.includes(k)))]; }
async function appliquerPerms(guild, g, c, rec, add, rem) {
  rec.permsAdd = add; rec.permsRemove = rem;
  chrono(rec, 'Permissions personnelles modifiées', c);
  journaliser(g, c, 'Permissions', `Permissions de ${rec.name || rec.id} modifiées`, rec.id);
}
async function executer(guild, g, c, kind, p) {
  if (kind === 'leave') {
    const rec = g.members[p.id]; if (!rec) return;
    rec.status = 'left'; rec.leftAt = Date.now(); rec.leaveReason = p.reason || '';
    g.teams.forEach(t => { if (t.leaderId === rec.id) t.leaderId = null; });
    await synchroniserRoles(guild, g, rec, { retirerTout: true });
    chrono(rec, `Départ enregistré${p.reason ? ' : ' + p.reason : ''}`, c);
    journaliser(g, c, 'Départ', `${rec.name || rec.id} quitte le staff`, rec.id);
    annoncer(guild, g, 'leave', `Départ du staff : ${rec.name || rec.id}`);
  } else if (kind === 'perms') {
    const rec = g.members[p.id]; if (!rec) return;
    await appliquerPerms(guild, g, c, rec, p.add, p.rem);
  } else if (kind === 'rank_delete') {
    g.ranks = g.ranks.filter(r => r.id !== p.id);
    journaliser(g, c, 'Grade supprimé', `Grade « ${p.name} » supprimé`);
  }
}
async function demander(guild, g, c, kind, payload, titre, summary, memberId) {
  if (!g.settings.approval) { await executer(guild, g, c, kind, payload); return false; }
  g.requests.push({ id: uid(), kind, payload, title: titre, summary, by: c.id, byName: c.nom, ts: Date.now(), memberId: memberId || null });
  journaliser(g, c, 'Demande', titre, memberId);
  return true;
}

/* ---------- Routeur ---------- */
async function handle({ client, guild, sess, req, url, rest, J, raw, readBody }) {
  try { rest = decodeURIComponent(rest || ''); } catch { return J(400, { error: 'invalid' }); }
  const g = G(guild.id), c = contexte(guild, g, sess), m = req.method;
  let b = {};
  if (m === 'POST' || m === 'PUT' || m === 'PATCH') { try { b = await readBody(req, 200000); } catch { return J(400, { error: 'invalid' }); } }
  try {
    if (!rest && m === 'GET') {
      if (!g.detected) { g.detected = true; await detecter(guild, g); sauver(); }
      return J(200, await construire(guild, g, c));
    }
    if (rest === '/enabled' && m === 'PUT') { exigerPerm(c, 'manage_settings'); g.enabled = !!b.enabled; sauver(); return J(200, { ok: true }); }

    if (rest === '/settings' && m === 'PATCH') {
      exigerPerm(c, 'manage_settings');
      const s = g.settings, a = b.announce || {};
      const ancienRole = s.staffRoleId, avait = s.autoRoles !== false;
      s.approval = !!b.approval; s.autoRoles = b.autoRoles !== false;
      s.staffRoleId = guild.roles.cache.has(b.staffRoleId) ? b.staffRoleId : null;
      s.announceChannelId = guild.channels.cache.has(b.announceChannelId) ? b.announceChannelId : null;
      s.announce = { join: !!a.join, promo: !!a.promo, leave: !!a.leave };
      journaliser(g, c, 'Réglages', 'Réglages du module modifiés');
      const actifs = Object.values(g.members).filter(k => k.status === 'active');
      if (ancienRole && ancienRole !== s.staffRoleId) await retirerAncienRole(guild, g, ancienRole, actifs);
      if (s.autoRoles && (!avait || ancienRole !== s.staffRoleId)) for (const k of actifs) await synchroniserRoles(guild, g, k);
      sauver(); return J(200, { ok: true });
    }

    if (rest === '/import' && m === 'POST') {
      exigerPerm(c, 'import');
      const r = await detecter(guild, g, { pending: true });
      const n = r.membres;
      sauver();
      return J(200, { ok: true, imported: n });
    }

    /* Grades */
    if (rest === '/ranks' && m === 'POST') {
      exigerPerm(c, 'manage_ranks');
      const name = txt(b.name, 40); if (!name) return J(400, { error: 'invalid' });
      const r = { id: uid(), name, color: hex(b.color), icon: txt(b.icon, 8), roleId: guild.roles.cache.has(b.roleId) ? b.roleId : null, permissions: nettoyerPerms(b.permissions) };
      if (!c.plein) { const miennes = c.mesPerms; if (r.permissions.some(k => !miennes.has(k))) throw err('perm_not_owned'); }
      g.ranks.push(r); journaliser(g, c, 'Grade créé', `Grade « ${name} » créé`); sauver(); return J(200, { ok: true, id: r.id });
    }
    if (rest === '/ranks/reorder' && m === 'POST') {
      exigerPerm(c, 'manage_ranks');
      const ordre = Array.isArray(b.order) ? b.order : [];
      if (ordre.length !== g.ranks.length || ordre.some(id => !g.ranks.some(r => r.id === id))) return J(400, { error: 'invalid' });
      g.ranks = ordre.map(id => g.ranks.find(r => r.id === id)); sauver(); return J(200, { ok: true });
    }
    let x = rest.match(/^\/ranks\/([\w-]+)$/);
    if (x) {
      exigerPerm(c, 'manage_ranks');
      const r = g.ranks.find(k => k.id === x[1]); if (!r) return J(404, { error: 'not_found' });
      exigerSurRang(c, g, r.id);
      if (m === 'PATCH') {
        const ancienRole = r.roleId;
        r.name = txt(b.name, 40) || r.name; r.color = hex(b.color); r.icon = txt(b.icon, 8);
        r.roleId = guild.roles.cache.has(b.roleId) ? b.roleId : null;
        const np = nettoyerPerms(b.permissions);
        if (!c.plein && np.some(k => !r.permissions.includes(k) && !c.mesPerms.has(k))) throw err('perm_not_owned');
        r.permissions = np; journaliser(g, c, 'Grade modifié', `Grade « ${r.name} » modifié`);
        const concernes = Object.values(g.members).filter(rec => rec.rankId === r.id && rec.status === 'active');
        if (ancienRole && ancienRole !== r.roleId) await retirerAncienRole(guild, g, ancienRole, concernes);
        for (const rec of concernes) await synchroniserRoles(guild, g, rec);
        sauver(); return J(200, { ok: true });
      }
      if (m === 'DELETE') {
        if (Object.values(g.members).some(k => k.rankId === r.id && k.status !== 'left')) throw err('rank_in_use');
        const attente = await demander(guild, g, c, 'rank_delete', { id: r.id, name: r.name }, `Suppression du grade « ${r.name} »`, 'Demandée depuis le CoreBoard');
        sauver(); return J(200, { ok: true, pending: attente });
      }
    }

    /* Équipes */
    if (rest === '/teams' && m === 'POST') {
      exigerPerm(c, 'manage_teams');
      const name = txt(b.name, 40); if (!name) return J(400, { error: 'invalid' });
      g.teams.push({ id: uid(), name, color: hex(b.color), leaderId: g.members[b.leaderId] ? b.leaderId : null, channelId: guild.channels.cache.has(b.channelId) ? b.channelId : null, roleId: guild.roles.cache.has(b.roleId) ? b.roleId : null });
      journaliser(g, c, 'Équipe créée', `Équipe « ${name} » créée`); sauver(); return J(200, { ok: true });
    }
    x = rest.match(/^\/teams\/([\w-]+)$/);
    if (x) {
      exigerPerm(c, 'manage_teams');
      const t = g.teams.find(k => k.id === x[1]); if (!t) return J(404, { error: 'not_found' });
      if (m === 'PATCH') {
        const ancienRole = t.roleId;
        t.name = txt(b.name, 40) || t.name; t.color = hex(b.color); t.leaderId = g.members[b.leaderId] ? b.leaderId : null;
        t.channelId = guild.channels.cache.has(b.channelId) ? b.channelId : null; t.roleId = guild.roles.cache.has(b.roleId) ? b.roleId : null;
        journaliser(g, c, 'Équipe modifiée', `Équipe « ${t.name} » modifiée`);
        const concernes = Object.values(g.members).filter(rec => (rec.teamIds || []).includes(t.id) && rec.status === 'active');
        if (ancienRole && ancienRole !== t.roleId) await retirerAncienRole(guild, g, ancienRole, concernes);
        for (const rec of concernes) await synchroniserRoles(guild, g, rec);
        sauver(); return J(200, { ok: true });
      }
      if (m === 'DELETE') {
        const concernes = Object.values(g.members).filter(rec => (rec.teamIds || []).includes(t.id) && rec.status === 'active');
        g.teams = g.teams.filter(k => k.id !== t.id);
        for (const rec of Object.values(g.members)) rec.teamIds = (rec.teamIds || []).filter(i => i !== t.id);
        await retirerAncienRole(guild, g, t.roleId, concernes);
        journaliser(g, c, 'Équipe supprimée', `Équipe « ${t.name} » supprimée`); sauver(); return J(200, { ok: true });
      }
    }

    /* Membres */
    if (rest === '/members' && m === 'POST') {
      exigerPerm(c, 'manage_members');
      const q = txt(b.member, 60); if (!q) return J(400, { error: 'invalid' });
      let mb = null;
      if (/^\d{17,20}$/.test(q)) mb = await membreDiscord(guild, q);
      else { const low = q.toLowerCase().replace(/^@/, ''); mb = guild.members.cache.find(z => z.displayName.toLowerCase() === low || z.user.username.toLowerCase() === low) || (await guild.members.search({ query: low, limit: 1 }).catch(() => null))?.first() || null; }
      if (!mb || mb.user.bot) return J(404, { error: 'member_not_found' });
      if (g.members[mb.id] && g.members[mb.id].status !== 'left') throw err('already_member');
      const rankId = g.ranks.some(r => r.id === b.rankId) ? b.rankId : null;
      exigerSurRang(c, g, rankId);
      const rec = { id: mb.id, name: mb.displayName, rankId, status: 'active', joinedAt: Date.now(), teamIds: [], timeline: [] };
      g.members[mb.id] = rec;
      chrono(rec, 'Arrivée dans le staff', c);
      journaliser(g, c, 'Arrivée', `${mb.displayName} rejoint le staff`, mb.id);
      await synchroniserRoles(guild, g, rec);
      annoncer(guild, g, 'join', `Bienvenue dans le staff : ${mb.displayName}`);
      sauver(); return J(200, { ok: true });
    }
    x = rest.match(/^\/members\/(\d{17,20})(\/leave)?$/);
    if (x) {
      const rec = g.members[x[1]]; if (!rec) return J(404, { error: 'not_found' });
      exigerSurRang(c, g, rec.rankId);
      if (x[2] && m === 'POST') {
        exigerPerm(c, 'manage_members');
        const attente = await demander(guild, g, c, 'leave', { id: rec.id, reason: txt(b.reason, 200) }, `Départ de ${rec.name || rec.id}`, txt(b.reason, 200) || 'Sans motif', rec.id);
        sauver(); return J(200, { ok: true, pending: attente });
      }
      if (!x[2] && m === 'PATCH') {
        exigerPerm(c, 'manage_members');
        const ancien = rec.rankId;
        const rankId = b.rankId && g.ranks.some(r => r.id === b.rankId) ? b.rankId : null;
        if (rankId !== ancien) exigerSurRang(c, g, rankId);
        let manager = b.managerId && g.members[b.managerId] && b.managerId !== rec.id ? b.managerId : null;
        for (let cur = manager, n = 0; cur && n < 50; n++) { if (cur === rec.id) throw err('cycle'); cur = g.members[cur] && g.members[cur].managerId; }
        rec.rankId = rankId; rec.managerId = manager;
        rec.teamIds = (Array.isArray(b.teamIds) ? b.teamIds : []).filter(i => g.teams.some(t => t.id === i));
        rec.skills = (Array.isArray(b.skills) ? b.skills : []).map(s => txt(s, 30)).filter(Boolean).slice(0, 15);
        rec.bio = txt(b.bio, 600);
        if (c.peut('view_notes')) rec.note = txt(b.note, 1000);
        if (rankId !== ancien) {
          const rn = n => (g.ranks.find(r => r.id === n) || {}).name || 'Sans grade';
          chrono(rec, `Grade : ${rn(ancien)} → ${rn(rankId)}`, c);
          journaliser(g, c, 'Promotion', `${rec.name || rec.id} : ${rn(ancien)} → ${rn(rankId)}`, rec.id);
          annoncer(guild, g, 'promo', `Changement de grade : ${rec.name || rec.id} (${rn(rankId)})`);
        }
        const add = nettoyerPerms(b.permsAdd), rem = nettoyerPerms(b.permsRemove);
        const change = JSON.stringify([...add].sort()) !== JSON.stringify([...(rec.permsAdd || [])].sort()) || JSON.stringify([...rem].sort()) !== JSON.stringify([...(rec.permsRemove || [])].sort());
        let pending = false;
        if (change) {
          exigerPerm(c, 'manage_perms');
          if (rec.id === c.id && guild.ownerId !== c.id) throw err('self_edit');
          if (!c.plein && add.some(k => !(rec.permsAdd || []).includes(k) && !c.mesPerms.has(k))) throw err('perm_not_owned');
          pending = await demander(guild, g, c, 'perms', { id: rec.id, add, rem }, `Permissions de ${rec.name || rec.id}`, 'Ajouts ou retraits personnalisés', rec.id);
        }
        await synchroniserRoles(guild, g, rec);
        sauver(); return J(200, { ok: true, pending });
      }
    }

    /* Validations */
    x = rest.match(/^\/validations\/([\w:-]+)\/(approve|refuse)$/);
    if (x && m === 'POST') {
      exigerPerm(c, 'approve');
      const ok = x[2] === 'approve';
      if (x[1].startsWith('m:')) {
        const rec = g.members[x[1].slice(2)]; if (!rec || rec.status !== 'pending') return J(404, { error: 'not_found' });
        if (ok) { rec.status = 'active'; chrono(rec, 'Fiche validée', c); journaliser(g, c, 'Validation', `Fiche de ${rec.name} validée`, rec.id); await synchroniserRoles(guild, g, rec); }
        else { delete g.members[rec.id]; journaliser(g, c, 'Validation', `Fiche de ${rec.name} refusée`); }
        sauver(); return J(200, { ok: true });
      }
      const i = g.requests.findIndex(r => r.id === x[1]); if (i < 0) return J(404, { error: 'not_found' });
      const r = g.requests[i];
      if (r.by === c.id) throw err('same_approver');
      g.requests.splice(i, 1);
      if (ok) await executer(guild, g, { id: c.id, nom: c.nom }, r.kind, r.payload);
      journaliser(g, c, ok ? 'Demande validée' : 'Demande refusée', r.title, r.memberId);
      sauver(); return J(200, { ok: true });
    }

    /* Journal */
    if (rest === '/journal' && m === 'GET') {
      exigerPerm(c, 'view_journal');
      const q = (url.searchParams.get('q') || '').toLowerCase(), lim = Math.min(Number(url.searchParams.get('limit')) || 50, 100), debut = Number(url.searchParams.get('cursor')) || 0;
      const liste = g.journal.filter(j => !q || `${j.title} ${j.description} ${j.actor.name}`.toLowerCase().includes(q));
      return J(200, { items: liste.slice(debut, debut + lim), cursor: liste.length > debut + lim ? String(debut + lim) : null });
    }
    if (rest === '/journal/export' && m === 'GET') {
      exigerPerm(c, 'view_journal');
      const fmt = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
      if (fmt === 'json') return raw(200, 'application/json; charset=utf-8', JSON.stringify(g.journal, null, 2), 'staff-journal.json');
      const cell = v => `"${String(v == null ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
      const lignes = g.journal.map(j => [new Date(j.ts).toISOString(), j.title, j.description, j.actor.name, j.targetId].map(cell).join(';'));
      return raw(200, 'text/csv; charset=utf-8', `\uFEFFdate;action;description;acteur;cible\n${lignes.join('\n')}`, 'staff-journal.csv');
    }
    return J(404, { error: 'unknown_route' });
  } catch (e) {
    if (e && e.code) return J(e.code === 'forbidden_perm' || e.code === 'forbidden_rank' ? 403 : 400, { error: e.code });
    console.error('[Staff] erreur :', e && e.message);
    return J(500, { error: 'staff' });
  }
}

module.exports = { handle, G, PERMS };
