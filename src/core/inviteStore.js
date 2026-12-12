'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Suivi des invitations : stockage (vraies tables SQLite) + configuration.
//
//  invite_joins  (guild, user)  qui a invité ce membre, avec quel code, quand, statut
//  invite_bonus  (guild, user)  invitations bonus (ajoutées / retirées à la main)
//
// Les compteurs d'un invitant sont calculés à la volée depuis invite_joins :
//   présents = arrivées valides dont le membre est toujours sur le serveur
//   partis   = arrivées valides dont le membre a quitté le serveur
//   faux     = arrivées non comptées (compte trop récent, départ quasi immédiat, auto-invitation)
//   total    = présents + bonus   (c'est la valeur utilisée par le classement et les paliers)
//
// Un membre = une seule ligne : s'il part puis revient, la ligne est mise à jour (pas de double comptage).
//
// Configuration (invite_config.json, dans la table kv → incluse dans les sauvegardes) :
//   { [guildId]: { enabled, channelId, announce, minAccountDays, removeOnDrop, tiers: [{ invites, roleId }] } }
//
// Sauvegarde Discord : fichier virtuel « invite_data.json » (même mécanisme que activity_stats.json).
// ─────────────────────────────────────────────────────────────────────────

const kv = require('./db');

const NOM_CONFIG = 'invite_config.json';
const NOM_VIRTUEL = 'invite_data.json';
const DEPART_RAPIDE_MS = 3 * 60 * 1000; // parti en moins de 3 min = arrivée non comptée
const MAX_PALIERS = 25;

// ── Configuration ───────────────────────────────────────────────────────
let cfgCache = null;
function toutesCfg() {
    if (!cfgCache) cfgCache = kv.lireJson(NOM_CONFIG, {});
    return cfgCache;
}
const defautCfg = () => ({
    enabled: false,        // opt-in : un serveur doit activer le suivi (évite des appels API inutiles partout)
    channelId: null,
    announce: false,
    minAccountDays: 3,     // compte plus récent que N jours → arrivée non comptée (0 = désactivé)
    removeOnDrop: false,   // retirer le rôle d'un palier si le total repasse sous le seuil
    tiers: [],
});

/** Config d'un serveur (null si jamais configuré, sauf create = true). */
function cfg(guildId, create = false) {
    const all = toutesCfg();
    const g = String(guildId);
    if (!all[g]) {
        if (!create) return null;
        all[g] = defautCfg();
    }
    const c = all[g];
    // Valeurs par défaut pour d'éventuels champs manquants
    for (const [k, v] of Object.entries(defautCfg())) if (c[k] === undefined) c[k] = v;
    if (!Array.isArray(c.tiers)) c.tiers = [];
    return c;
}
function sauverCfg() {
    if (!cfgCache) return;
    kv.ecrireDiffere(NOM_CONFIG, JSON.stringify(cfgCache));
}
function paliersTries(guildId) {
    return [...(cfg(guildId)?.tiers || [])].sort((a, b) => a.invites - b.invites);
}

// ── Tables ──────────────────────────────────────────────────────────────
let S = null;
function init() {
    if (S) return S;
    const bd = kv.bd();
    bd.exec(`
        CREATE TABLE IF NOT EXISTS invite_joins (
            guild_id   TEXT NOT NULL,
            user_id    TEXT NOT NULL,
            inviter_id TEXT,
            code       TEXT,
            kind       TEXT NOT NULL DEFAULT 'unknown',
            joined_at  INTEGER NOT NULL,
            left_at    INTEGER,
            fake       INTEGER NOT NULL DEFAULT 0,
            rejoins    INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (guild_id, user_id)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_invite_joins_inviter ON invite_joins (guild_id, inviter_id);
        CREATE TABLE IF NOT EXISTS invite_bonus (
            guild_id TEXT NOT NULL,
            user_id  TEXT NOT NULL,
            bonus    INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (guild_id, user_id)
        ) WITHOUT ROWID;
    `);

    // Sous-requête commune : une ligne par invitant avec ses compteurs (bonus compris).
    const CLASSEMENT = `
        SELECT ids.user_id AS user_id,
               COALESCE(j.presents, 0) AS presents,
               COALESCE(j.partis, 0)   AS partis,
               COALESCE(j.faux, 0)     AS faux,
               COALESCE(b.bonus, 0)    AS bonus,
               COALESCE(j.presents, 0) + COALESCE(b.bonus, 0) AS total
        FROM (
            SELECT inviter_id AS user_id FROM invite_joins WHERE guild_id = @g AND inviter_id IS NOT NULL
            UNION
            SELECT user_id FROM invite_bonus WHERE guild_id = @g AND bonus <> 0
        ) AS ids
        LEFT JOIN (
            SELECT inviter_id,
                   SUM(CASE WHEN fake = 0 AND left_at IS NULL     THEN 1 ELSE 0 END) AS presents,
                   SUM(CASE WHEN fake = 0 AND left_at IS NOT NULL THEN 1 ELSE 0 END) AS partis,
                   SUM(fake) AS faux
            FROM invite_joins WHERE guild_id = @g AND inviter_id IS NOT NULL GROUP BY inviter_id
        ) AS j ON j.inviter_id = ids.user_id
        LEFT JOIN invite_bonus AS b ON b.guild_id = @g AND b.user_id = ids.user_id`;

    S = {
        CLASSEMENT,
        arrivee: bd.prepare('SELECT * FROM invite_joins WHERE guild_id = ? AND user_id = ?'),
        upsert: bd.prepare(`INSERT INTO invite_joins (guild_id, user_id, inviter_id, code, kind, joined_at, left_at, fake, rejoins)
            VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0)
            ON CONFLICT (guild_id, user_id) DO UPDATE SET inviter_id = excluded.inviter_id, code = excluded.code,
            kind = excluded.kind, joined_at = excluded.joined_at, left_at = NULL, fake = excluded.fake,
            rejoins = rejoins + 1`),
        depart: bd.prepare('UPDATE invite_joins SET left_at = ?, fake = ? WHERE guild_id = ? AND user_id = ?'),
        bonusLire: bd.prepare('SELECT bonus FROM invite_bonus WHERE guild_id = ? AND user_id = ?'),
        bonusEcrire: bd.prepare(`INSERT INTO invite_bonus (guild_id, user_id, bonus) VALUES (?, ?, ?)
            ON CONFLICT (guild_id, user_id) DO UPDATE SET bonus = excluded.bonus`),
        stats: bd.prepare(`SELECT * FROM (${CLASSEMENT}) WHERE user_id = @u`),
        top: bd.prepare(`SELECT * FROM (${CLASSEMENT}) WHERE total > 0 ORDER BY total DESC, presents DESC, user_id LIMIT @limite OFFSET @decalage`),
        compter: bd.prepare(`SELECT COUNT(*) AS n FROM (${CLASSEMENT}) WHERE total > 0`),
        rang: bd.prepare(`SELECT COUNT(*) AS n FROM (${CLASSEMENT}) WHERE total > @total`),
        presentsListe: bd.prepare('SELECT user_id FROM invite_joins WHERE guild_id = ? AND left_at IS NULL'),
        invites: bd.prepare('SELECT * FROM invite_joins WHERE guild_id = ? AND inviter_id = ? ORDER BY joined_at DESC LIMIT ?'),
        invitesTotal: bd.prepare('SELECT COUNT(*) AS n FROM invite_joins WHERE guild_id = ? AND inviter_id = ?'),
        resetInvitant: bd.prepare('DELETE FROM invite_joins WHERE guild_id = ? AND inviter_id = ?'),
        resetBonusUn: bd.prepare('DELETE FROM invite_bonus WHERE guild_id = ? AND user_id = ?'),
        resetJoinsTous: bd.prepare('DELETE FROM invite_joins WHERE guild_id = ?'),
        resetBonusTous: bd.prepare('DELETE FROM invite_bonus WHERE guild_id = ?'),
        // Dashboard web : arrivées récentes, résumé du serveur, courbe journalière, invitations les plus utilisées
        recentes: bd.prepare('SELECT * FROM invite_joins WHERE guild_id = ? ORDER BY joined_at DESC LIMIT ? OFFSET ?'),
        resume: bd.prepare(`SELECT COUNT(*) AS suivis,
                SUM(CASE WHEN fake = 0 AND left_at IS NULL     THEN 1 ELSE 0 END) AS presents,
                SUM(CASE WHEN fake = 0 AND left_at IS NOT NULL THEN 1 ELSE 0 END) AS partis,
                SUM(fake) AS faux,
                SUM(CASE WHEN kind = 'vanity'  THEN 1 ELSE 0 END) AS vanity,
                SUM(CASE WHEN kind = 'unknown' THEN 1 ELSE 0 END) AS inconnus
            FROM invite_joins WHERE guild_id = ?`),
        serie: bd.prepare(`SELECT CAST(joined_at / 86400000 AS INTEGER) AS jour,
                SUM(CASE WHEN fake = 0 THEN 1 ELSE 0 END) AS valides, SUM(fake) AS faux
            FROM invite_joins WHERE guild_id = ? AND joined_at >= ? GROUP BY jour ORDER BY jour`),
        codes: bd.prepare(`SELECT code, inviter_id, COUNT(*) AS n,
                SUM(CASE WHEN fake = 0 AND left_at IS NULL THEN 1 ELSE 0 END) AS presents
            FROM invite_joins WHERE guild_id = ? AND kind = 'invite' AND code IS NOT NULL
            GROUP BY code, inviter_id ORDER BY n DESC, code LIMIT ?`),
    };
    return S;
}

const nb = v => Number(v) || 0;
function ligneStats(l) {
    return l
        ? { userId: l.user_id, presents: nb(l.presents), partis: nb(l.partis), faux: nb(l.faux), bonus: nb(l.bonus), total: nb(l.total) }
        : null;
}
const vide = userId => ({ userId, presents: 0, partis: 0, faux: 0, bonus: 0, total: 0 });

// ── Écriture ────────────────────────────────────────────────────────────
/** Ligne d'arrivée d'un membre (ou null). */
function arrivee(guildId, userId) {
    return init().arrivee.get(String(guildId), String(userId)) || null;
}

/** Enregistre (ou met à jour) l'arrivée d'un membre. inviterId peut être null (URL perso / inconnu). */
function enregistrerArrivee(guildId, userId, { inviterId = null, code = null, kind = 'unknown', fake = false, maintenant = Date.now() } = {}) {
    init().upsert.run(String(guildId), String(userId), inviterId ? String(inviterId) : null, code, kind, maintenant, fake ? 1 : 0);
}

/**
 * Enregistre le départ d'un membre. Un départ en moins de 3 minutes rend l'arrivée « fausse ».
 * Renvoie l'ancienne ligne (pour recalculer l'invitant) ou null si le membre n'était pas suivi.
 */
function enregistrerDepart(guildId, userId, maintenant = Date.now()) {
    const s = init();
    const ligne = s.arrivee.get(String(guildId), String(userId));
    if (!ligne || ligne.left_at) return null;
    const fake = ligne.fake || (maintenant - ligne.joined_at < DEPART_RAPIDE_MS) ? 1 : 0;
    s.depart.run(maintenant, fake, String(guildId), String(userId));
    return ligne;
}

/** Ajoute (ou retire, si négatif) des invitations bonus. Renvoie le nouveau bonus. */
function ajouterBonus(guildId, userId, delta) {
    const s = init();
    const actuel = nb(s.bonusLire.get(String(guildId), String(userId))?.bonus);
    const nouveau = Math.max(-1_000_000, Math.min(1_000_000, actuel + Math.trunc(delta)));
    if (nouveau === 0) s.resetBonusUn.run(String(guildId), String(userId));
    else s.bonusEcrire.run(String(guildId), String(userId), nouveau);
    return nouveau;
}

/** Remet à zéro un invitant (ses arrivées attribuées + son bonus) ou tout le serveur. */
function reinitialiser(guildId, userId = null) {
    const s = init();
    kv.transaction(() => {
        if (userId) {
            s.resetInvitant.run(String(guildId), String(userId));
            s.resetBonusUn.run(String(guildId), String(userId));
        } else {
            s.resetJoinsTous.run(String(guildId));
            s.resetBonusTous.run(String(guildId));
        }
    });
}

// ── Lecture ─────────────────────────────────────────────────────────────
function stats(guildId, userId) {
    const l = init().stats.get({ g: String(guildId), u: String(userId) });
    return ligneStats(l) || vide(String(userId));
}
function top(guildId, limite = 10, decalage = 0) {
    return init().top.all({ g: String(guildId), limite, decalage }).map(ligneStats);
}
function nombreInvitants(guildId) {
    return nb(init().compter.get({ g: String(guildId) })?.n);
}
/** Position (1 = premier) d'un membre qui a `total` invitations. */
function rang(guildId, total) {
    return nb(init().rang.get({ g: String(guildId), total })?.n) + 1;
}
/** Membres encore marqués « présents » (sert à rattraper les départs survenus bot éteint). */
function membresMarquesPresents(guildId) {
    return init().presentsListe.all(String(guildId)).map(l => l.user_id);
}
/** Dernières personnes invitées par un membre. */
function invites(guildId, inviterId, limite = 20) {
    const s = init();
    return {
        lignes: s.invites.all(String(guildId), String(inviterId), limite),
        total: nb(s.invitesTotal.get(String(guildId), String(inviterId))?.n),
    };
}

/** Dernières arrivées suivies du serveur (toutes invitations confondues), pour le dashboard. */
function recentes(guildId, limite = 20, decalage = 0) {
    return init().recentes.all(String(guildId), limite, decalage);
}
/** Compteurs globaux d'un serveur (arrivées suivies, présents, partis, non comptées, URL perso, origine inconnue). */
function resumeServeur(guildId) {
    const l = init().resume.get(String(guildId)) || {};
    return { suivis: nb(l.suivis), presents: nb(l.presents), partis: nb(l.partis), faux: nb(l.faux), vanity: nb(l.vanity), inconnus: nb(l.inconnus) };
}
/** Arrivées par jour (UTC) depuis `depuisMs` : [{ jour: 'AAAA-MM-JJ', valides, faux }]. Les jours sans arrivée sont absents. */
function serieArrivees(guildId, depuisMs) {
    return init().serie.all(String(guildId), depuisMs).map(l => ({
        jour: new Date(nb(l.jour) * 86_400_000).toISOString().slice(0, 10), valides: nb(l.valides), faux: nb(l.faux),
    }));
}
/** Invitations (codes) les plus utilisées. */
function codesPopulaires(guildId, limite = 8) {
    return init().codes.all(String(guildId), limite).map(l => ({ code: l.code, inviterId: l.inviter_id || null, uses: nb(l.n), presents: nb(l.presents) }));
}

// ── Sauvegarde Discord (fichier virtuel) ────────────────────────────────
function exporterJson() {
    const bd = init() && kv.bd();
    return JSON.stringify({
        joins: bd.prepare('SELECT * FROM invite_joins').all().map(l => ({ ...l })),
        bonus: bd.prepare('SELECT * FROM invite_bonus').all().map(l => ({ ...l })),
    });
}
function importerObjet(obj) {
    const bd = kv.bd();
    init();
    const joins = Array.isArray(obj?.joins) ? obj.joins : [];
    const bonus = Array.isArray(obj?.bonus) ? obj.bonus : [];
    kv.transaction(() => {
        bd.exec('DELETE FROM invite_joins; DELETE FROM invite_bonus;');
        const ij = bd.prepare(`INSERT OR REPLACE INTO invite_joins
            (guild_id, user_id, inviter_id, code, kind, joined_at, left_at, fake, rejoins) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const l of joins) {
            if (!l?.guild_id || !l?.user_id) continue;
            ij.run(String(l.guild_id), String(l.user_id), l.inviter_id ? String(l.inviter_id) : null, l.code ?? null,
                String(l.kind || 'unknown'), nb(l.joined_at), l.left_at == null ? null : nb(l.left_at), nb(l.fake) ? 1 : 0, nb(l.rejoins));
        }
        const ib = bd.prepare('INSERT OR REPLACE INTO invite_bonus (guild_id, user_id, bonus) VALUES (?, ?, ?)');
        for (const b of bonus) if (b?.guild_id && b?.user_id) ib.run(String(b.guild_id), String(b.user_id), nb(b.bonus));
    });
}
kv.enregistrerVirtuel(NOM_VIRTUEL, {
    exporter: exporterJson,
    importer(texte) { importerObjet(JSON.parse(texte)); },
});

module.exports = {
    init, cfg, sauverCfg, paliersTries, MAX_PALIERS,
    arrivee, enregistrerArrivee, enregistrerDepart, ajouterBonus, reinitialiser,
    stats, top, nombreInvitants, rang, invites, membresMarquesPresents,
    recentes, resumeServeur, serieArrivees, codesPopulaires,
    exporterJson, importerObjet,
};