'use strict';
// Assistant serveur : crée les rôles, catégories et salons adaptés à un type de serveur.
// Rien n'est supprimé sans un « oui » explicite ; sinon ce qui existe déjà (même nom) est conservé.
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');

// Salons : "emoji nom" ; préfixe "v:" = vocal.
const cat = (key, nom, salons, mode = 'public') => ({ key, nom, salons, mode });
const INFOS = () => cat('infos', '📌 Informations', ['👋 bienvenue', '📜 règlement', '📢 annonces'], 'lecture');
const STAFF = () => cat('staff', '🛡️ Staff', ['💼 staff', '📋 logs', 'v:🔒 réunion'], 'staff');
const DISCUSSION = extra => cat('discussion', '💬 Discussion', ['💬 général', '📸 médias', '🤖 commandes', ...extra]);
const VOCAL = extra => cat('vocal', '🔊 Vocaux', ['v:🔊 Général', 'v:🎙️ Détente', ...extra]);
const AIDE = () => cat('aide', '🎫 Support', ['❓ aide', '💡 suggestions']);

// [nom, couleur]
const type = (nom, desc, roles, categories) => ({ nom, desc, roles, categories });
const TYPES = {
  gaming: type('Gaming', 'Jeux, clans, esport', [['Capitaine', '#8b7cff'], ['Joueur', '#3fa9f5'], ['Recrue', '#99aab5']],
    [DISCUSSION(['🎬 clips']), cat('jeux', '🎮 Jeux', ['🔎 recherche-de-joueurs', '🏆 tournois', '📈 classements']), VOCAL(['v:🎮 Équipe 1', 'v:🎮 Équipe 2'])]),
  communaute: type('Communauté', 'Discussion et rencontres', [['Animateur', '#f5b942'], ['Actif', '#4fd17f']],
    [DISCUSSION(['🙋 présentations', '🔢 comptage']), cat('activites', '🎉 Activités', ['🎉 événements', '📊 sondages', '🎂 anniversaires']), VOCAL(['v:🎵 Musique'])]),
  streamer: type('Streamer', 'Twitch, YouTube, TikTok', [['Streamer', '#ff5c72'], ['VIP', '#f5b942'], ['Abonné', '#c77dff']],
    [cat('lives', '🔴 Contenu', ['🔴 lives', '📺 vidéos', '📅 planning'], 'lecture'), DISCUSSION(['🎨 fanarts', '🎬 clips']), VOCAL(['v:🔴 En live'])]),
  roleplay: type('Roleplay', 'RP textuel ou en jeu', [['Maître du jeu', '#c77dff'], ['Personnage validé', '#4fd17f'], ['Voyageur', '#99aab5']],
    [cat('univers', '📖 Univers', ['📖 lore', '🗺️ carte', '🧾 fiches-modèle'], 'lecture'), cat('rp', '🎭 Roleplay', ['📝 fiches', '🏙️ ville', '🌲 forêt', '🍺 taverne']), DISCUSSION(['🗨️ hors-rp']), VOCAL(['v:🎭 Scène RP'])]),
  anime: type('Anime et manga', 'Fans, fanarts, collections', [['Sensei', '#ff7eb6'], ['Otaku', '#c77dff']],
    [DISCUSSION(['🔢 comptage']), cat('anime', '🌸 Anime et manga', ['📺 animes', '📚 mangas', '⚠️ spoilers', '🎨 fanarts', '🃏 collections']), VOCAL(['v:🍿 Visionnage'])]),
  support: type('Support', 'Aide d’un projet ou d’un bot', [['Support', '#ff7a3d'], ['Testeur', '#60d5ff'], ['Utilisateur', '#99aab5']],
    [cat('produit', '📦 Produit', ['📝 changelog', '📚 documentation', '🚦 statut'], 'lecture'), cat('entraide', '🎫 Assistance', ['❓ aide', '🐛 bugs', '💡 suggestions', '🌍 english']), DISCUSSION([]), cat('vocal', '🔊 Vocaux', ['v:🎧 Assistance'])]),
  etudes: type('Études', 'Révisions, classes, entraide', [['Tuteur', '#4fd17f'], ['Étudiant', '#3fa9f5']],
    [DISCUSSION([]), cat('cours', '📚 Travail', ['📚 ressources', '❓ entraide', '🧮 maths', '🗣️ langues', '📅 examens']), cat('vocal', '🔊 Salles d’étude', ['v:🤫 Silence', 'v:👥 Groupe 1', 'v:👥 Groupe 2'])]),
  boutique: type('Boutique', 'Vente et services', [['Vendeur', '#f5b942'], ['Client fidèle', '#c77dff'], ['Client', '#3fa9f5']],
    [cat('vitrine', '🛍️ Boutique', ['🛒 catalogue', '🏷️ promotions', '✅ réalisations'], 'lecture'), cat('commandes', '📦 Commandes', ['📝 passer-commande', '⭐ avis', '❓ questions']), DISCUSSION([]), cat('vocal', '🔊 Vocaux', ['v:📞 Service client'])]),
  asso: type('Association', 'Club, collectif, bénévoles', [['Bureau', '#2dd4bf'], ['Bénévole', '#4fd17f'], ['Adhérent', '#3fa9f5']],
    [DISCUSSION(['🙋 présentations']), cat('projets', '🤝 Vie de l’asso', ['📅 agenda', '🧩 projets', '🙌 bénévolat', '🗳️ votes']), VOCAL(['v:🏛️ Assemblée'])]),
  art: type('Création', 'Dessin, photo, montage', [['Artiste', '#ff9f5a'], ['Amateur', '#99aab5']],
    [DISCUSSION([]), cat('galerie', '🎨 Galerie', ['🖌️ dessins', '📷 photos', '🎞️ montages', '🗒️ critiques', '🏅 concours']), VOCAL(['v:🎨 Atelier'])]),
  tech: type('Développement', 'Code, informatique, projets', [['Mentor', '#60d5ff'], ['Développeur', '#4fd17f'], ['Débutant', '#99aab5']],
    [DISCUSSION(['📰 veille']), cat('code', '💻 Code', ['❓ aide-code', '🟨 javascript', '🐍 python', '🚀 projets', '🔍 revue-de-code']), VOCAL(['v:👨‍💻 Pair programming'])]),
  musique: type('Musique', 'Artistes et auditeurs', [['Artiste', '#a3e635'], ['Producteur', '#f5b942'], ['Auditeur', '#99aab5']],
    [DISCUSSION([]), cat('studio', '🎵 Musique', ['🎧 partages', '🎤 compositions', '🗒️ retours', '🤝 collaborations']), VOCAL(['v:🎶 Écoute', 'v:🎙️ Studio'])]),
};

const STAFF_ROLES = [
  { nom: 'Administration', couleur: '#e8510d', staff: true, perms: [P.ManageGuild, P.ManageChannels, P.ManageMessages, P.KickMembers, P.BanMembers, P.ModerateMembers] },
  { nom: 'Modération', couleur: '#2ecc71', staff: true, perms: [P.ManageMessages, P.KickMembers, P.ModerateMembers] },
];

/** « 💬・général » et « general » sont considérés comme le même nom. */
const cle = nom => String(nom).normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');
const nomSalon = brut => {
  const vocal = brut.startsWith('v:');
  const [emoji, ...reste] = (vocal ? brut.slice(2) : brut).split(' ');
  return { vocal, nom: vocal ? `${emoji} ${reste.join(' ')}` : `${emoji}・${reste.join(' ')}` };
};

function definition(k) {
  const t = Object.prototype.hasOwnProperty.call(TYPES, k) ? TYPES[k] : null;
  if (!t) return null;
  return {
    ...t,
    roles: [...STAFF_ROLES, ...t.roles.map(([nom, couleur]) => ({ nom, couleur })), { nom: 'Membre', couleur: '#b5bac1' }],
    categories: [INFOS(), ...t.categories, ...(k === 'support' ? [] : [AIDE()]), STAFF()],
  };
}

const listeTypes = () => Object.entries(TYPES).map(([k, t]) => ({ k, n: t.nom, d: t.desc }));

/** Aperçu : ce qui sera créé et ce qui existe déjà sur le serveur. */
// k : un type prédéfini, ou directement un plan généré par l'IA.
const resoudre = k => (k && typeof k === 'object' ? k : definition(k));

function plan(guild, k) {
  const d = resoudre(k);
  if (!d) return null;
  const roles = new Set(guild.roles.cache.map(r => cle(r.name)));
  const salons = new Set(guild.channels.cache.filter(c => c.type !== ChannelType.GuildCategory).map(c => cle(c.name)));
  const cats = new Set(guild.channels.cache.filter(c => c.type === ChannelType.GuildCategory).map(c => cle(c.name)));
  return {
    roles: d.roles.map(r => ({ nom: r.nom, couleur: r.couleur, existe: roles.has(cle(r.nom)) })),
    categories: d.categories.map(c => ({
      key: c.key, nom: c.nom, mode: c.mode, existe: cats.has(cle(c.nom)),
      salons: c.salons.map(nomSalon).map(s => ({ ...s, existe: salons.has(cle(s.nom)) })),
    })),
  };
}

/** Raison qui empêche de lancer la création, ou null. */
function blocage(guild, member) {
  const besoin = [P.ManageRoles, P.ManageChannels];
  if (!member || !member.permissions.has([P.ManageGuild, ...besoin])) {
    return 'Il te faut les permissions « Gérer le serveur », « Gérer les rôles » et « Gérer les salons ».';
  }
  const moi = guild.members.me;
  if (!moi || !moi.permissions.has(besoin)) return 'CoreLab a besoin des permissions « Gérer les rôles » et « Gérer les salons ».';
  return null;
}

/** Ce qui peut être supprimé. `garder` : salons à ne pas toucher (celui de la commande). */
function existant(guild, member, garder = []) {
  // Le salon de logs de protection créé à l'arrivée du bot n'est jamais supprimé (même renommé ou déplacé).
  const cfg = require('./config').getGuildConfig(guild.id);
  const proteges = new Set([guild.rulesChannelId, guild.publicUpdatesChannelId,
    cfg.protection_setup_channel_id, cfg.protection_log_channel_id, ...garder].filter(Boolean).map(String));
  const tous = [...guild.channels.cache.values()].filter(c => !c.isThread?.() && !proteges.has(c.id)
    && !(c.type === ChannelType.GuildText && cle(c.name) === 'logsprotection'));
  const proprio = member?.id === guild.ownerId;
  return {
    salons: tous.filter(c => c.type !== ChannelType.GuildCategory),
    categories: tous.filter(c => c.type === ChannelType.GuildCategory),
    // Jamais @everyone, les rôles de bots/boost, les rôles de la personne ni ceux au-dessus d'elle ou du bot.
    roles: [...guild.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed && r.editable
      && !member.roles.cache.has(r.id) && (proprio || r.comparePositionTo(member.roles.highest) < 0)),
  };
}

/** Supprimer demande d'être propriétaire ou administrateur. */
const peutSupprimer = (guild, member) => !!member && (member.id === guild.ownerId || member.permissions.has(P.Administrator));

const enCours = new Map(); // guildId -> { running, fait, total, crees, ignores, erreurs }
const etat = guildId => enCours.get(String(guildId)) || null;

/** Lance la création. Renvoie le suivi (mis à jour en direct) et la promesse de fin. */
function lancer(guild, member, { type: k, categories, roles, supprimer, garder }) {
  if (etat(guild.id)?.running) return { erreur: 'Une création est déjà en cours sur ce serveur.' };
  const d = resoudre(k);
  if (!d) return { erreur: 'Type de serveur inconnu.' };
  const non = blocage(guild, member);
  if (non) return { erreur: non };

  const cats = d.categories.filter(c => !Array.isArray(categories) || categories.includes(c.key));
  const rolesChoisis = d.roles.filter(r => !Array.isArray(roles) || roles.includes(r.nom));
  if (!cats.length && !rolesChoisis.length) return { erreur: 'Rien à créer : sélectionne au moins un rôle ou une catégorie.' };

  const veutSalons = supprimer?.salons === true, veutRoles = supprimer?.roles === true;
  if ((veutSalons || veutRoles) && !peutSupprimer(guild, member)) return { erreur: 'Seul un administrateur peut supprimer.' };
  const ex = existant(guild, member, garder);
  const aSupprimer = {
    salons: veutSalons ? [...ex.salons, ...ex.categories] : [],
    roles: veutRoles ? ex.roles : [],
  };

  const nbSalons = cats.reduce((n, c) => n + c.salons.length + 1, 0);
  if (guild.channels.cache.size - aSupprimer.salons.length + nbSalons > 500) return { erreur: 'La limite de 500 salons serait dépassée.' };
  if (guild.roles.cache.size - aSupprimer.roles.length + rolesChoisis.length > 250) return { erreur: 'La limite de 250 rôles serait dépassée.' };

  const suivi = { running: true, fait: 0, total: nbSalons + rolesChoisis.length + aSupprimer.salons.length + aSupprimer.roles.length, supprimes: [], crees: [], ignores: [], erreurs: [] };
  enCours.set(String(guild.id), suivi);
  const fin = construire(guild, member, cats, rolesChoisis, suivi, aSupprimer)
    .catch(e => suivi.erreurs.push(e.message))
    .then(() => { suivi.running = false; return suivi; });
  return { suivi, fin };
}

async function construire(guild, member, cats, roles, suivi, aSupprimer) {
  const moi = guild.members.me;
  const reason = `Assistant serveur CoreLab (${member.user.tag})`;
  const etape = async (libelle, action) => {
    try { const r = await action(); suivi.crees.push(libelle); return r; }
    catch (e) { suivi.erreurs.push(`${libelle} : ${e.message}`); return null; }
    finally { suivi.fait++; }
  };
  const ignorer = libelle => { suivi.ignores.push(libelle); suivi.fait++; };

  // Droits relevés avant toute suppression.
  const droitsMembre = member.permissions;

  // Salons d'abord (les catégories en dernier), puis les rôles.
  for (const x of [...aSupprimer.salons, ...aSupprimer.roles]) {
    suivi.encours = `Suppression de ${x.name}`;
    try { await x.delete(reason); suivi.supprimes.push(x.name); }
    catch (e) { suivi.erreurs.push(`Suppression de ${x.name} : ${e.message}`); }
    suivi.fait++;
  }

  // Du plus haut au plus bas : chaque nouveau rôle se place sous le précédent.
  const staff = [];
  const aChoisir = []; // rôles NEUFS et sans permission, proposés dans le menu
  for (const r of roles) {
    let role = guild.roles.cache.find(x => cle(x.name) === cle(r.nom));
    const neuf = !role;
    if (role) ignorer(`@${r.nom}`);
    else {
      // On ne donne jamais une permission que la personne ou le bot n'a pas.
      const permissions = (r.perms || []).filter(p => droitsMembre.has(p) && moi.permissions.has(p));
      suivi.encours = `@${r.nom}`;
      role = await etape(`@${r.nom}`, () => guild.roles.create({ name: r.nom, color: r.couleur, hoist: !!r.staff, permissions, reason }));
    }
    if (role && r.staff) staff.push(role);
    if (role && neuf && r.choisissable && !r.staff) aChoisir.push(role);
  }
  for (const s of STAFF_ROLES) {
    const role = guild.roles.cache.find(x => cle(x.name) === cle(s.nom));
    if (role && !staff.some(x => x.id === role.id)) staff.push(role);
  }

  const droits = mode => {
    if (mode === 'public') return [];
    const prive = mode === 'staff';
    const bloque = prive ? [P.ViewChannel] : [P.SendMessages];
    const permis = prive ? [P.ViewChannel] : [P.SendMessages];
    return [
      { id: moi.id, allow: [P.ViewChannel, P.SendMessages].filter(p => moi.permissions.has(p)) },
      ...staff.map(r => ({ id: r.id, allow: permis.filter(p => moi.permissions.has(p)) })),
      { id: guild.roles.everyone.id, deny: bloque.filter(p => moi.permissions.has(p)) },
    ];
  };

  for (const c of cats) {
    let parent = guild.channels.cache.find(x => x.type === ChannelType.GuildCategory && cle(x.name) === cle(c.nom));
    if (parent) ignorer(c.nom);
    else parent = await etape(c.nom, () => guild.channels.create({ name: c.nom, type: ChannelType.GuildCategory, permissionOverwrites: droits(c.mode), reason }));
    for (const s of c.salons.map(nomSalon)) {
      suivi.encours = s.nom;
      const existe = guild.channels.cache.some(x => x.type !== ChannelType.GuildCategory && cle(x.name) === cle(s.nom));
      // Sans la catégorie, un salon privé serait créé visible par tout le monde : on ne le crée pas.
      if (existe) ignorer(s.nom);
      else if (!parent) { suivi.erreurs.push(`${s.nom} : catégorie non créée`); suivi.fait++; }
      else {
        await etape(s.nom, () => guild.channels.create({
          name: s.nom, type: s.vocal ? ChannelType.GuildVoice : ChannelType.GuildText, parent: parent.id, reason,
          // Dans une catégorie existante, on applique quand même la restriction voulue.
          ...(c.mode === 'public' ? {} : { permissionOverwrites: droits(c.mode) }),
        }));
      }
    }
  }

  const salonRoles = guild.channels.cache.find(x => x.type === ChannelType.GuildText && cle(x.name) === 'roles');
  if (aChoisir.length && salonRoles) {
    suivi.encours = 'le menu des rôles';
    try {
      await require('../commands/roleMenu').publierMenu(guild, salonRoles, aChoisir);
      suivi.crees.push('Menu des rôles');
    } catch (e) { suivi.erreurs.push(`Menu des rôles : ${e.message}`); }
  }
}

module.exports = { STAFF_ROLES, cle, listeTypes, definition, plan, blocage, existant, peutSupprimer, lancer, etat };
