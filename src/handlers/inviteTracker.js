'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Suivi des invitations — détection de l'invitation utilisée à chaque arrivée.
//
// Principe : Discord ne dit pas quelle invitation un nouveau membre a utilisée. On garde donc en
// mémoire le nombre d'utilisations de chaque invitation du serveur ; à chaque arrivée on relit la
// liste et on cherche celle dont le compteur a augmenté.
//   • invitation à usage limité épuisée (supprimée par Discord) → repérée par sa disparition
//   • URL personnalisée du serveur (vanity)                    → repérée par son compteur d'utilisations
//   • aucune piste (ex. arrivée par un widget, ou bot sans permission) → « inconnu »
//
// Les arrivées d'un même serveur sont traitées une par une (file d'attente), sinon deux arrivées
// simultanées se mélangeraient. Le bot a besoin de la permission « Gérer le serveur ».
//
// Fonctionne uniquement si le suivi est activé sur le serveur (/invitations config actif:True).
// ─────────────────────────────────────────────────────────────────────────

const { PermissionFlagsBits } = require('discord.js');
const store = require('../core/inviteStore');

const RESYNC_MS = 30 * 60 * 1000;          // resynchronisation périodique du cache
const GARDE_SUPPRESSION_MS = 15 * 1000;    // une invitation supprimée reste connue 15 s (cas « usage unique »)
const MAX_MEMBRES_RECONCILIATION = 10_000; // au-delà, on ne recharge pas toute la liste des membres au démarrage

const cache = new Map();   // guildId → Map(code → { uses, maxUses, inviterId })
const vanity = new Map();  // guildId → nombre d'utilisations de l'URL personnalisée
const files = new Map();   // guildId → promesse en cours (file d'attente par serveur)
const dernierAvertissement = new Map();

const pause = ms => new Promise(r => setTimeout(r, ms));

function avertir(guild, message) {
    const maintenant = Date.now();
    if (maintenant - (dernierAvertissement.get(guild.id) || 0) < 10 * 60 * 1000) return;
    dernierAvertissement.set(guild.id, maintenant);
    console.warn(`[Invitations] ${guild.name} (${guild.id}) : ${message}`);
}

/** Exécute fn après tout ce qui est déjà en attente pour ce serveur. */
function enFile(guildId, fn) {
    const precedent = files.get(guildId) || Promise.resolve();
    const suivant = precedent.catch(() => { }).then(fn);
    files.set(guildId, suivant);
    suivant.catch(() => { }).finally(() => { if (files.get(guildId) === suivant) files.delete(guildId); });
    return suivant;
}

function peutSuivre(guild) {
    return !!guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild);
}

// ── Cache des invitations ───────────────────────────────────────────────
async function instantane(guild) {
    const map = new Map();
    const liste = await guild.invites.fetch();
    for (const inv of liste.values()) {
        map.set(inv.code, { uses: inv.uses ?? 0, maxUses: inv.maxUses ?? 0, inviterId: inv.inviter?.id ?? null });
    }
    return map;
}

/** (Re)construit le cache d'un serveur. À appeler dans la file du serveur. */
async function amorcer(guild) {
    const c = store.cfg(guild.id);
    if (!c?.enabled) { cache.delete(guild.id); vanity.delete(guild.id); return false; }
    if (!peutSuivre(guild)) {
        avertir(guild, 'permission « Gérer le serveur » manquante : impossible de lire les invitations.');
        return false;
    }
    try {
        cache.set(guild.id, await instantane(guild));
        vanity.delete(guild.id);
        if (guild.vanityURLCode) {
            const v = await guild.fetchVanityData().catch(() => null);
            if (v) vanity.set(guild.id, v.uses);
        }
        return true;
    } catch (e) {
        avertir(guild, `lecture des invitations impossible : ${e.message}`);
        return false;
    }
}

const rafraichir = guild => enFile(guild.id, () => amorcer(guild));
function oublier(guildId) { cache.delete(guildId); vanity.delete(guildId); }

// ── Détection ───────────────────────────────────────────────────────────
/** Compare l'état actuel au cache et renvoie { kind, code, inviterId }. À appeler dans la file du serveur. */
async function detecter(guild) {
    const inconnu = { kind: 'unknown', code: null, inviterId: null };
    const avant = cache.get(guild.id);
    let apres;
    try {
        apres = await instantane(guild);
    } catch (e) {
        avertir(guild, `lecture des invitations impossible : ${e.message}`);
        return inconnu;
    }
    if (!avant) { // pas de point de comparaison : on le crée, cette arrivée restera « inconnue »
        cache.set(guild.id, apres);
        return inconnu;
    }

    // 1) invitation dont le compteur a augmenté
    const candidats = [];
    for (const [code, inv] of apres) {
        const delta = inv.uses - (avant.get(code)?.uses ?? 0);
        if (delta > 0) candidats.push({ code, ...inv });
    }
    // 2) sinon : invitation à usage limité qui vient d'atteindre son maximum (Discord la supprime)
    if (!candidats.length) {
        for (const [code, ancien] of avant) {
            if (!apres.has(code) && ancien.maxUses && ancien.uses + 1 >= ancien.maxUses) candidats.push({ code, ...ancien });
        }
    }
    const choisi = candidats[0] || null;

    // 3) sinon : URL personnalisée du serveur
    let viaVanity = false;
    if (guild.vanityURLCode) {
        const v = await guild.fetchVanityData().catch(() => null);
        if (v) {
            const prev = vanity.get(guild.id);
            if (prev != null && v.uses > prev) {
                viaVanity = !choisi;
                vanity.set(guild.id, viaVanity ? prev + 1 : prev); // le surplus éventuel reste « en attente »
            } else {
                vanity.set(guild.id, v.uses);
            }
        }
    }

    // Met le cache à jour : une seule utilisation est « consommée » par arrivée ; si le compteur a augmenté
    // de plus, le reste est gardé en attente pour l'arrivée suivante (arrivées simultanées).
    const nouveau = new Map();
    for (const [code, inv] of apres) {
        const base = avant.get(code)?.uses ?? 0;
        const delta = inv.uses - base;
        nouveau.set(code, { ...inv, uses: delta > 0 ? base + (choisi && choisi.code === code ? 1 : 0) : inv.uses });
    }
    cache.set(guild.id, nouveau);

    if (choisi) return { kind: choisi.inviterId ? 'invite' : 'unknown', code: choisi.code, inviterId: choisi.inviterId };
    if (viaVanity) return { kind: 'vanity', code: guild.vanityURLCode, inviterId: null };
    return inconnu;
}

// ── Récompenses par palier ──────────────────────────────────────────────
function roleProblem(guild, role) {
    try { return require('../commands/roleMenu').roleProblem(guild, role); } catch { return null; }
}

/**
 * Donne (et, si l'option est active, retire) les rôles de palier d'un invitant selon son total actuel.
 * Renvoie la liste des paliers qui viennent d'être obtenus.
 */
async function appliquerRecompenses(guild, userId, { depart = false } = {}) {
    const c = store.cfg(guild.id);
    if (!c?.enabled || !c.tiers.length) return [];
    if (depart && !c.removeOnDrop) return []; // un départ ne peut rien donner
    const membre = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
    if (!membre) return [];
    const total = store.stats(guild.id, userId).total;
    const obtenus = [];
    for (const palier of store.paliersTries(guild.id)) {
        const role = guild.roles.cache.get(palier.roleId);
        if (!role || roleProblem(guild, role)) continue;
        const atteint = total >= palier.invites;
        const possede = membre.roles.cache.has(role.id);
        try {
            if (atteint && !possede) {
                await membre.roles.add(role, `Récompense d'invitations (${palier.invites})`);
                obtenus.push(palier);
            } else if (!atteint && possede && c.removeOnDrop) {
                await membre.roles.remove(role, `Invitations sous le palier (${palier.invites})`);
            }
        } catch (e) {
            avertir(guild, `rôle ${role.name} impossible à gérer : ${e.message}`);
        }
    }
    return obtenus;
}

/** Applique les paliers à tous les invitants du classement (après l'ajout d'un palier). */
async function appliquerATous(guild) {
    let donnes = 0;
    for (const ligne of store.top(guild.id, 500, 0)) {
        const obtenus = await appliquerRecompenses(guild, ligne.userId).catch(() => []);
        donnes += obtenus.length;
        await pause(400);
    }
    return donnes;
}

// ── Annonces ────────────────────────────────────────────────────────────
async function salonAnnonce(guild) {
    const c = store.cfg(guild.id);
    if (!c?.announce || !c.channelId) return null;
    const salon = guild.channels.cache.get(c.channelId) || await guild.channels.fetch(c.channelId).catch(() => null);
    return salon?.isTextBased?.() ? salon : null;
}

async function envoyer(guild, contenu) {
    const salon = await salonAnnonce(guild);
    if (!salon) return;
    await salon.send({ content: contenu.slice(0, 1900), allowedMentions: { parse: [] } })
        .catch(e => avertir(guild, `annonce impossible dans #${salon.name} : ${e.message}`));
}

async function annoncerArrivee(guild, membre, det, fake) {
    let texte;
    if (det.kind === 'invite') {
        const total = store.stats(guild.id, det.inviterId).total;
        texte = `👋 ${membre} a rejoint le serveur, invité par <@${det.inviterId}> (**${total}** invitation${total > 1 ? 's' : ''}).`;
    } else if (det.kind === 'vanity') {
        texte = `👋 ${membre} a rejoint le serveur via l'URL personnalisée.`;
    } else {
        texte = `👋 ${membre} a rejoint le serveur (impossible de savoir qui l'a invité).`;
    }
    if (fake && det.kind === 'invite') texte += '\n-# Arrivée non comptée (compte trop récent).';
    await envoyer(guild, texte);
}

async function annoncerPaliers(guild, userId, obtenus) {
    for (const p of obtenus) {
        await envoyer(guild, `🏆 <@${userId}> atteint **${p.invites} invitation${p.invites > 1 ? 's' : ''}** et reçoit <@&${p.roleId}> !`);
    }
}

// ── Événements ──────────────────────────────────────────────────────────
function traiterArrivee(membre) {
    const guild = membre.guild;
    const c = store.cfg(guild.id);
    if (!c?.enabled || membre.user?.bot) return Promise.resolve();
    return enFile(guild.id, async () => {
        const det = await detecter(guild);
        const ageJours = (Date.now() - membre.user.createdTimestamp) / 86_400_000;
        const fake = (c.minAccountDays > 0 && ageJours < c.minAccountDays) || det.inviterId === membre.id;
        const ancienne = store.arrivee(guild.id, membre.id);
        store.enregistrerArrivee(guild.id, membre.id, { inviterId: det.inviterId, code: det.code, kind: det.kind, fake });

        // L'invitant actuel (et l'ancien, si le membre est revenu par une autre invitation) voient leur total changer.
        const concernes = new Set([det.inviterId, ancienne?.inviter_id].filter(Boolean));
        for (const id of concernes) {
            const obtenus = await appliquerRecompenses(guild, id).catch(e => { avertir(guild, `récompenses : ${e.message}`); return []; });
            if (obtenus.length && id === det.inviterId) await annoncerPaliers(guild, id, obtenus);
        }
        await annoncerArrivee(guild, membre, det, fake);
    }).catch(e => console.error('[Invitations] arrivée :', e.message));
}

function traiterDepart(membre) {
    const guild = membre.guild;
    if (!store.cfg(guild.id)?.enabled || membre.user?.bot) return Promise.resolve();
    return enFile(guild.id, async () => {
        const ligne = store.enregistrerDepart(guild.id, membre.id);
        if (ligne?.inviter_id) await appliquerRecompenses(guild, ligne.inviter_id, { depart: true });
    }).catch(e => console.error('[Invitations] départ :', e.message));
}

/** Rattrape les départs survenus pendant que le bot était éteint (petits et moyens serveurs uniquement). */
async function reconcilier(guild) {
    if (guild.memberCount > MAX_MEMBRES_RECONCILIATION) return;
    const suivis = store.membresMarquesPresents(guild.id);
    if (!suivis.length) return;
    const membres = await guild.members.fetch().catch(() => null);
    if (!membres) return;
    let n = 0;
    for (const id of suivis) {
        if (!membres.has(id) && store.enregistrerDepart(guild.id, id)) n++;
    }
    if (n) console.log(`[Invitations] ${guild.name} : ${n} départ(s) rattrapé(s).`);
}

let demarre = false;
function registerInviteTracker(client) {
    const demarrer = async () => {
        if (demarre) return;
        demarre = true;
        for (const guild of client.guilds.cache.values()) {
            if (!store.cfg(guild.id)?.enabled) continue;
            await rafraichir(guild).catch(() => { });
            await enFile(guild.id, () => reconcilier(guild)).catch(e => console.error('[Invitations] rattrapage :', e.message));
            await pause(500); // étale les appels API au démarrage
        }
        setInterval(async () => {
            for (const guild of client.guilds.cache.values()) {
                if (!store.cfg(guild.id)?.enabled) continue;
                await rafraichir(guild).catch(() => { });
                await pause(500);
            }
        }, RESYNC_MS).unref();
        console.log('✅ Suivi des invitations initialisé.');
    };
    client.once('clientReady', demarrer);
    client.once('ready', demarrer);

    client.on('guildMemberAdd', m => { traiterArrivee(m); });
    client.on('guildMemberRemove', m => { traiterDepart(m); });

    client.on('inviteCreate', invite => {
        const g = invite.guild?.id;
        const map = g && cache.get(g);
        if (map) map.set(invite.code, { uses: invite.uses ?? 0, maxUses: invite.maxUses ?? 0, inviterId: invite.inviter?.id ?? null });
    });
    client.on('inviteDelete', invite => {
        const g = invite.guild?.id;
        if (!g || !cache.has(g)) return;
        // On garde l'invitation un instant : si c'est un usage unique qui vient d'être consommé, l'arrivée la cherchera encore.
        setTimeout(() => cache.get(g)?.delete(invite.code), GARDE_SUPPRESSION_MS).unref();
    });
    client.on('guildDelete', guild => oublier(guild.id));

    // Rôle de palier supprimé : on retire le palier
    client.on('roleDelete', role => {
        try {
            const c = store.cfg(role.guild.id);
            if (!c || !c.tiers.some(t => t.roleId === role.id)) return;
            c.tiers = c.tiers.filter(t => t.roleId !== role.id);
            store.sauverCfg();
        } catch (e) { console.error('[Invitations] roleDelete :', e.message); }
    });
}

module.exports = { registerInviteTracker, rafraichir, oublier, appliquerRecompenses, appliquerATous, peutSuivre, _test: { detecter, cache, vanity, traiterArrivee, traiterDepart } };
