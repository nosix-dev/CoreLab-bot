'use strict';

// ────────────────────────────────────────────────
// Définition des compteurs disponibles pour /serverstats-setup
// (imite le fonctionnement du bot "ServerStats" : des salons vocaux
// verrouillés, dont le nom affiche une statistique du serveur, mis à
// jour périodiquement par src/tasks/serverStats.js)
//
// 5.5.54 : l'intent GuildPresences est retiré. Le compteur « En ligne »
// utilise le nombre approximatif renvoyé par Discord
// (GET /guilds/:id?with_counts=true), mis en cache 9 min par serveur.
// 5.5.68 : la catégorie « CoreLabStats » est placée tout en haut du serveur.
// ────────────────────────────────────────────────

const { Routes, ChannelType } = require('discord.js');

const TYPES_COMPTEURS = {
  membres: { emoji: '👥', libelle: 'Membres' },
  humains: { emoji: '🧑', libelle: 'Humains' },
  bots: { emoji: '🤖', libelle: 'Bots' },
  en_ligne: { emoji: '🟢', libelle: 'En ligne' },
  salons: { emoji: '💬', libelle: 'Salons' },
  roles: { emoji: '🎭', libelle: 'Rôles' },
  boosts: { emoji: '🚀', libelle: 'Boosts' },
};

// Types qui nécessitent le cache des membres complet (fetch coûteux, fait seulement si besoin).
const TYPES_NECESSITANT_FETCH_MEMBRES = new Set(['humains', 'bots']);

// Gros serveurs : pas de téléchargement complet de la liste des membres.
const LIMITE_FETCH_MEMBRES = 1500;

// Nombre « en ligne » : cache par serveur (Discord ne permet que 2 renommages / 10 min par salon).
const PRESENCE_TTL_MS = 9 * 60 * 1000;
const presenceCache = new Map(); // guildId → { count, ts }
const presenceEnCours = new Map(); // guildId → Promise

// Placement de la catégorie des statistiques tout en haut (une seule fois par catégorie).
const NOM_CATEGORIE_STATS = 'corelabstats';
const DELAIS_PLACEMENT_MS = [3000, 15000]; // laisse le temps à la catégorie d'être créée
const categoriesPlacees = new Set();
const placementPrevu = new Set(); // guildId

async function placerCategorieEnHaut(guild) {
  const categorie = guild.channels?.cache.find(
    c => c.type === ChannelType.GuildCategory &&
      c.name.toLowerCase().replace(/[^a-z]/g, '').includes(NOM_CATEGORIE_STATS),
  );
  if (!categorie || categoriesPlacees.has(categorie.id)) return;
  categoriesPlacees.add(categorie.id);
  try {
    await categorie.setPosition(0);
  } catch (e) {
    categoriesPlacees.delete(categorie.id);
    console.warn(`[serverstats] Catégorie non déplacée (${guild.id}) : ${e.message}`);
  }
}

function prevoirPlacement(guild) {
  if (placementPrevu.has(guild.id)) return;
  placementPrevu.add(guild.id);
  DELAIS_PLACEMENT_MS.forEach((delai, i) => {
    setTimeout(() => {
      if (i === DELAIS_PLACEMENT_MS.length - 1) placementPrevu.delete(guild.id);
      placerCategorieEnHaut(guild);
    }, delai).unref?.();
  });
}

/**
 * Remonte immédiatement la catégorie des compteurs tout en haut.
 * Renvoie null si c'est bon, sinon le message d'erreur de Discord.
 */
async function remonterCategorie(guild, categorie) {
  try {
    await categorie.setPosition(0);
    categoriesPlacees.add(categorie.id);
    return null;
  } catch (e) {
    console.warn(`[serverstats] Catégorie non déplacée (${guild.id}) : ${e.message}`);
    return e.message;
  }
}

function necessiteFetchMembres(types) {
  return types.some(t => TYPES_NECESSITANT_FETCH_MEMBRES.has(t));
}

/** Récupère (ou relit en cache) le nombre approximatif de membres en ligne. */
async function rafraichirEnLigne(guild, force = false) {
  if (!guild) return 0;
  const id = guild.id;
  const c = presenceCache.get(id);
  if (!force && c && Date.now() - c.ts < PRESENCE_TTL_MS) return c.count;
  if (presenceEnCours.has(id)) return presenceEnCours.get(id);

  const p = (async () => {
    try {
      const data = await guild.client.rest.get(Routes.guild(id), {
        query: new URLSearchParams({ with_counts: 'true' }),
      });
      const count = Number(data?.approximate_presence_count) || 0;
      presenceCache.set(id, { count, ts: Date.now() });
      return count;
    } catch (e) {
      // en cas d'échec, on garde l'ancienne valeur si elle existe
      return c ? c.count : (Number(guild.approximatePresenceCount) || 0);
    } finally {
      presenceEnCours.delete(id);
    }
  })();
  presenceEnCours.set(id, p);
  return p;
}

/**
 * Prépare les données nécessaires aux compteurs demandés :
 *  - humains / bots : fetch des membres seulement si le cache est incomplet (≤ 1500 membres)
 *  - en_ligne       : nombre approximatif fourni par Discord
 * Place aussi la catégorie des statistiques en haut du serveur.
 */
async function preparerCompteurs(guild, types) {
  if (!guild || !Array.isArray(types)) return;
  prevoirPlacement(guild);
  if (necessiteFetchMembres(types)) {
    const total = guild.memberCount || 0;
    if (total <= LIMITE_FETCH_MEMBRES && guild.members.cache.size < total * 0.95) {
      await guild.members.fetch().catch(() => {});
    }
  }
  if (types.includes('en_ligne')) await rafraichirEnLigne(guild);
}

// Calcule la valeur actuelle d'un type de compteur pour une guilde.
// Suppose que preparerCompteurs() a été appelé en amont.
function calculerValeur(guild, type) {
  switch (type) {
    case 'membres':
      return guild.memberCount;
    case 'humains':
      return guild.members.cache.filter(m => !m.user.bot).size;
    case 'bots':
      return guild.members.cache.filter(m => m.user.bot).size;
    case 'en_ligne':
      return presenceCache.get(guild.id)?.count ?? (Number(guild.approximatePresenceCount) || 0);
    case 'salons':
      return guild.channels.cache.size;
    case 'roles':
      return guild.roles.cache.size;
    case 'boosts':
      return guild.premiumSubscriptionCount || 0;
    default:
      return 0;
  }
}

function construireNomSalon(type, valeur) {
  const def = TYPES_COMPTEURS[type];
  if (!def) return null;
  return `${def.emoji} ${def.libelle} : ${valeur}`.slice(0, 100);
}

module.exports = {
  TYPES_COMPTEURS,
  necessiteFetchMembres,
  preparerCompteurs,
  remonterCategorie,
  rafraichirEnLigne,
  calculerValeur,
  construireNomSalon,
};