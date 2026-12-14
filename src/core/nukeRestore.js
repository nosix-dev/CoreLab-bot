'use strict';
// src/core/nukeRestore.js : restauration après un nuke.
// Un instantané des rôles et salons est tenu à jour ; ce qui est supprimé est mis de côté (7 jours)
// puis recréé avec ses permissions, automatiquement ou depuis le dashboard.

const { ChannelType, PermissionFlagsBits, PermissionsBitField, AuditLogEvent } = require('discord.js');
const { obtenirConfigGuilde } = require('./config');
const kv = require('./db');

const RETENTION_MS = 7 * 24 * 3600 * 1000;
const MAX_SUPPRIMES = 500;
const MAX_MEMBRES_ROLE = 2000;
const CALME_MS = 10000;          // attend la fin de la rafale avant de recréer
const MAX_AUTO_PAR_HEURE = 10;   // évite une boucle suppression / recréation
const PAUSE_MS = 350;
const TYPES = new Set([ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory,
    ChannelType.GuildAnnouncement, ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia]);
const RAISON = 'CoreLab : restauration après un nuke';

const etats = new Map();         // guildId -> { pret, roles, channels, deleted }
const minuteurs = new Map();
const rafales = new Map();       // guildId:executorId -> { debut, dates, timer }
const autos = new Map();         // guildId:executorId -> [dates]
const enCours = new Set();
const derniers = new Map();      // guildId -> dernier bilan
let pause = ms => new Promise(r => setTimeout(r, ms));

const actif = id => obtenirConfigGuilde(id).nuke_restore_enabled === true;
const fichier = id => `data/nuke_restore_${id}.json`;

function etat(guildId) {
    let e = etats.get(guildId);
    if (!e) {
        e = kv.lireJson(fichier(guildId), {});
        e = { pret: !!e.pret, roles: e.roles || {}, channels: e.channels || {}, deleted: e.deleted || [] };
        etats.set(guildId, e);
    }
    return e;
}
function sauver(guildId) {
    const e = etat(guildId), limite = Date.now() - RETENTION_MS;
    e.deleted = e.deleted.filter(d => d.at >= limite).slice(-MAX_SUPPRIMES);
    kv.ecrireDiffere(fichier(guildId), JSON.stringify(e));
}

const surcharges = c => [...(c.permissionOverwrites?.cache.values() || [])]
    .map(o => ({ id: o.id, type: o.type, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() }));

function photoSalon(c) {
    return {
        name: c.name, type: c.type, parentId: c.parentId || null, position: c.rawPosition ?? 0,
        topic: c.topic || undefined, nsfw: c.nsfw || undefined, rateLimitPerUser: c.rateLimitPerUser || undefined,
        bitrate: c.bitrate || undefined, userLimit: c.userLimit || undefined,
        tags: c.availableTags?.length ? c.availableTags.map(t => ({ name: t.name, moderated: t.moderated, emoji: t.emoji })) : undefined,
        overwrites: surcharges(c),
    };
}
function photoRole(r, membres) {
    return {
        name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable,
        permissions: r.permissions.bitfield.toString(), position: r.rawPosition ?? r.position ?? 0,
        members: membres.slice(0, MAX_MEMBRES_ROLE),
    };
}
function membresParRole(guild) {
    const map = new Map();
    for (const m of guild.members.cache.values()) {
        for (const id of m.roles.cache.keys()) {
            if (!map.has(id)) map.set(id, []);
            map.get(id).push(m.id);
        }
    }
    return map;
}
// Les membres absents du cache gardent les rôles connus au dernier instantané.
const fusionMembres = (guild, actuels, anciens = []) =>
    [...new Set([...actuels, ...anciens.filter(id => !guild.members.cache.has(id))])];

function mettreDeCote(e, kind, id, data, by) {
    if (e.deleted.some(d => d.id === id)) return null;
    const entree = { kind, id, data, at: Date.now(), by: by?.id || null, byName: by?.tag || by?.username || null, newId: null };
    e.deleted.push(entree);
    return entree;
}

/** Met à jour l'instantané sans perdre ce qui pointait vers un élément supprimé. */
function actualiser(guild) {
    if (!actif(guild.id) || guild.available === false) return false;
    const e = etat(guild.id);
    // Disparu sans évènement (bot hors ligne) : on le met de côté.
    if (e.pret) {
        for (const [id, d] of Object.entries(e.roles)) if (!guild.roles.cache.has(id)) mettreDeCote(e, 'role', id, d);
        for (const [id, d] of Object.entries(e.channels)) if (!guild.channels.cache.has(id)) mettreDeCote(e, 'channel', id, d);
    }
    const perdus = new Set(e.deleted.filter(d => !d.newId).map(d => d.id));

    const membres = membresParRole(guild), roles = {};
    for (const r of guild.roles.cache.values()) {
        if (r.id === guild.id || r.managed) continue;
        roles[r.id] = photoRole(r, fusionMembres(guild, membres.get(r.id) || [], e.roles[r.id]?.members));
    }
    const channels = {};
    for (const c of guild.channels.cache.values()) {
        if (!TYPES.has(c.type)) continue;
        const neuf = photoSalon(c), ancien = e.channels[c.id];
        if (ancien) {
            if (!neuf.parentId && perdus.has(ancien.parentId)) neuf.parentId = ancien.parentId;
            for (const o of ancien.overwrites) if (perdus.has(o.id) && !neuf.overwrites.some(n => n.id === o.id)) neuf.overwrites.push(o);
        }
        channels[c.id] = neuf;
    }
    Object.assign(e, { pret: true, roles, channels });
    sauver(guild.id);
    return true;
}
function planifier(guild) {
    if (!guild || !actif(guild.id) || minuteurs.has(guild.id)) return;
    const t = setTimeout(() => {
        minuteurs.delete(guild.id);
        try { actualiser(guild); } catch (err) { console.error('[NukeRestore] instantané :', err.message); }
    }, 20000);
    t.unref?.();
    minuteurs.set(guild.id, t);
}

async function auteur(guild, type, targetId) {
    try {
        const connu = await require('./auditJournal').acteurRecent(guild, type, targetId, 700);
        if (connu) return connu;
        const logs = await guild.fetchAuditLogs({ type, limit: 5 });
        // Uniquement l'entrée qui vise bien cet élément : jamais d'attribution « au hasard ».
        return logs.entries.find(x => (x.target?.id || x.targetId) === targetId)?.executor || null;
    } catch { return null; }
}

function deConfiance(guild, userId) {
    if (userId === guild.client.user.id) return true;
    // Propriétaire : restauré comme les autres, sauf si l'option est coupée.
    if (userId === guild.ownerId) return obtenirConfigGuilde(guild.id).nuke_restore_owner === false;
    const trusted = obtenirConfigGuilde(guild.id).security_antinuke?.trusted_roles || [];
    return trusted.some(id => guild.members.cache.get(userId)?.roles.cache.has(id));
}

async function supprime(kind, objet) {
    const guild = objet.guild;
    if (!guild || !actif(guild.id)) return;
    if (kind === 'role' && objet.managed) return;
    if (kind === 'channel' && !TYPES.has(objet.type)) return;
    const e = etat(guild.id);
    const table = kind === 'role' ? e.roles : e.channels;
    const data = table[objet.id] || (kind === 'role' ? photoRole(objet, []) : photoSalon(objet));
    delete table[objet.id];
    const entree = mettreDeCote(e, kind, objet.id, data);
    if (!entree) return;
    sauver(guild.id);

    const by = await auteur(guild, kind === 'role' ? AuditLogEvent.RoleDelete : AuditLogEvent.ChannelDelete, objet.id);
    if (!by) return;
    entree.by = by.id;
    entree.byName = by.tag || by.username || null;
    sauver(guild.id);
    compter(guild, by.id, entree.at);
}

// Rafale : mêmes seuil et fenêtre que l'anti-nuke. Les bots comptent aussi.
function compter(guild, userId, date) {
    const cfg = obtenirConfigGuilde(guild.id);
    if (cfg.nuke_restore_auto === false || deConfiance(guild, userId)) return;
    const cle = `${guild.id}:${userId}`, fenetre = (cfg.anti_nuke_window_seconds || 10) * 1000;
    const r = rafales.get(cle) || { debut: null, dates: [], timer: null };
    rafales.set(cle, r);
    r.dates = r.dates.filter(t => date - t < fenetre).concat(date);
    if (r.debut === null) {
        if (r.dates.length < (cfg.anti_nuke_threshold || 3)) return;
        r.debut = Math.min(...r.dates);
    }
    clearTimeout(r.timer);
    r.timer = setTimeout(() => restaurerAuto(guild, userId, cle), CALME_MS);
}

async function restaurerAuto(guild, userId, cle) {
    const r = rafales.get(cle);
    if (!r) return;
    if (enCours.has(guild.id)) { r.timer = setTimeout(() => restaurerAuto(guild, userId, cle), CALME_MS); return; }
    rafales.delete(cle);
    const recents = (autos.get(cle) || []).filter(t => Date.now() - t < 3600000);
    if (recents.length >= MAX_AUTO_PAR_HEURE) return journal(guild, '⚠️ Restauration automatique suspendue : suppressions à répétition. Retire le compte responsable puis restaure depuis le dashboard.');
    autos.set(cle, recents.concat(Date.now()));
    const ids = etat(guild.id).deleted.filter(d => d.by === userId && !d.newId && d.at >= r.debut).map(d => d.id);
    try {
        const b = await restaurer(guild, ids);
        await journal(guild, `♻️ Restauration après nuke (suppressions par <@${userId}>) : **${b.roles}** rôle(s) et **${b.channels}** salon(s) recréés.${b.errors.length ? `\n⚠️ ${b.errors.length} erreur(s) : ${b.errors.slice(0, 5).join(' | ')}` : ''}`);
    } catch (err) { console.error('[NukeRestore] auto :', err.message); }
}

async function journal(guild, texte) {
    const cfg = obtenirConfigGuilde(guild.id);
    const id = cfg.security_alert_channel || cfg.protection_log_channel_id;
    // Le salon de logs a pu être supprimé puis recréé : on suit le nouvel identifiant.
    const salon = id && guild.channels.cache.get(resoudre(etat(guild.id), id));
    await salon?.send({ content: texte.slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => { });
}

function resoudre(e, id) {
    for (let i = 0; i < 10; i++) {
        const d = e.deleted.find(x => x.id === id);
        if (!d?.newId) break;
        id = d.newId;
    }
    return id;
}

function overwritesCibles(guild, e, liste) {
    const out = [];
    for (const o of liste) {
        const id = resoudre(e, o.id);
        if (o.type === 0 && !guild.roles.cache.has(id)) continue;
        out.push({ id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) });
    }
    return out;
}
const enOptions = o => Object.fromEntries([
    ...new PermissionsBitField(BigInt(o.allow)).toArray().map(p => [p, true]),
    ...new PermissionsBitField(BigInt(o.deny)).toArray().map(p => [p, false]),
]);

/** Recrée les éléments supprimés (ids = null : tous ceux pas encore restaurés). */
async function restaurer(guild, ids = null) {
    if (enCours.has(guild.id)) throw new Error('restauration_en_cours');
    const moi = guild.members.me;
    if (!moi?.permissions.has([PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels])) throw new Error('permissions_manquantes');
    enCours.add(guild.id);
    const bilan = { roles: 0, channels: 0, members: 0, errors: [], at: Date.now() };
    try {
        const e = etat(guild.id);
        const voulu = ids && new Set(ids);
        const liste = e.deleted.filter(d => !d.newId && (!voulu || voulu.has(d.id)));
        const essayer = async (nom, fn) => {
            try { await fn(); } catch (err) { bilan.errors.push(`${nom} : ${err.message}`); }
            await pause(PAUSE_MS);
        };

        // 1) Rôles (du plus bas au plus haut), avec leur position et leurs membres
        const roles = liste.filter(d => d.kind === 'role').sort((a, b) => a.data.position - b.data.position);
        const crees = [];
        for (const d of roles) await essayer(`Rôle ${d.data.name}`, async () => {
            let perms = BigInt(d.data.permissions);
            // Discord refuse qu'un bot accorde une permission qu'il n'a pas.
            if (!moi.permissions.has(PermissionFlagsBits.Administrator)) perms &= moi.permissions.bitfield;
            const r = await guild.roles.create({ name: d.data.name, color: d.data.color, hoist: d.data.hoist, mentionable: d.data.mentionable, permissions: perms, reason: RAISON });
            d.newId = r.id;
            crees.push({ role: r.id, position: d.data.position });
            bilan.roles++;
            sauver(guild.id);
        });
        if (crees.length) await essayer('Ordre des rôles', () => guild.roles.setPositions(
            crees.map(c => ({ role: c.role, position: Math.max(1, Math.min(c.position, moi.roles.highest.position - 1)) }))));

        // 2) Catégories puis salons
        const salons = liste.filter(d => d.kind === 'channel').sort((a, b) =>
            (b.data.type === ChannelType.GuildCategory) - (a.data.type === ChannelType.GuildCategory) || a.data.position - b.data.position);
        const places = [];
        for (const d of salons) await essayer(`Salon ${d.data.name}`, async () => {
            const s = d.data, parent = s.parentId && resoudre(e, s.parentId);
            const opts = {
                name: s.name, type: s.type, permissionOverwrites: overwritesCibles(guild, e, s.overwrites), reason: RAISON,
                parent: parent && guild.channels.cache.has(parent) ? parent : undefined,
                topic: s.topic, nsfw: s.nsfw, rateLimitPerUser: s.rateLimitPerUser, userLimit: s.userLimit,
                bitrate: s.bitrate && Math.min(s.bitrate, guild.maximumBitrate || 96000), availableTags: s.tags,
            };
            const c = await guild.channels.create(opts);
            d.newId = c.id;
            places.push({ channel: c.id, position: s.position });
            bilan.channels++;
            sauver(guild.id);
        });
        if (places.length) await essayer('Ordre des salons', () => guild.channels.setPositions(places));

        // 3) Salons restés en place : remettre les permissions des rôles recréés et la catégorie
        for (const [id, s] of Object.entries(e.channels)) {
            const c = guild.channels.cache.get(id);
            if (!c) continue;
            for (const o of s.overwrites) {
                const d = roles.find(x => x.id === o.id && x.newId);
                if (d) await essayer(`Permissions de ${s.name}`, () => c.permissionOverwrites.create(d.newId, enOptions(o), { reason: RAISON }));
            }
            const cat = salons.find(x => x.id === s.parentId && x.newId);
            if (cat && c.parentId !== cat.newId) await essayer(`Catégorie de ${s.name}`, () => c.setParent(cat.newId, { lockPermissions: false, reason: RAISON }));
        }

        // 4) Membres des rôles
        if (obtenirConfigGuilde(guild.id).nuke_restore_members !== false) {
            for (const d of roles.filter(x => x.newId)) {
                for (const uid of d.data.members) {
                    const m = guild.members.cache.get(uid) || await guild.members.fetch(uid).catch(() => null);
                    if (m) await essayer(`Rôle ${d.data.name} pour ${uid}`, async () => { await m.roles.add(d.newId, RAISON); bilan.members++; });
                }
            }
        }
        sauver(guild.id);
        derniers.set(guild.id, bilan);
        return bilan;
    } finally {
        enCours.delete(guild.id);
        planifier(guild);
    }
}

async function preparer(guild) {
    if (!actif(guild.id)) return;
    await guild.members.fetch().catch(err => console.warn('[NukeRestore] membres :', err.message));
    actualiser(guild);
}

/** Données de la page du dashboard. */
function resume(guild) {
    if (actif(guild.id) && !etat(guild.id).pret) actualiser(guild);
    const e = etat(guild.id);
    return {
        enabled: actif(guild.id), running: enCours.has(guild.id), last: derniers.get(guild.id) || null,
        snapshot: { roles: Object.keys(e.roles).length, channels: Object.keys(e.channels).length },
        deleted: e.deleted.filter(d => !d.newId && d.at >= Date.now() - RETENTION_MS).reverse()
            .map(d => ({ id: d.id, kind: d.kind, type: d.data.type ?? null, name: d.data.name, at: d.at, by: d.by, byName: d.byName })),
    };
}

function register(client) {
    client.on('channelDelete', c => supprime('channel', c).catch(err => console.error('[NukeRestore] salon :', err.message)));
    client.on('roleDelete', r => supprime('role', r).catch(err => console.error('[NukeRestore] rôle :', err.message)));
    for (const ev of ['channelCreate', 'roleCreate', 'guildMemberAdd']) client.on(ev, x => planifier(x.guild));
    for (const ev of ['channelUpdate', 'roleUpdate', 'guildMemberUpdate']) client.on(ev, (_, x) => planifier(x.guild));
    client.once('clientReady', async () => {
        for (const guild of client.guilds.cache.values()) {
            if (!actif(guild.id)) continue;
            await preparer(guild).catch(err => console.error('[NukeRestore] démarrage :', err.message));
            await pause(1000);
        }
        // Prend aussi en compte les serveurs qui viennent d'activer l'option.
        setInterval(() => {
            for (const guild of client.guilds.cache.values()) {
                if (!actif(guild.id)) continue;
                const t = etat(guild.id).pret ? Promise.resolve(planifier(guild)) : preparer(guild);
                t.catch(err => console.error('[NukeRestore] instantané :', err.message));
            }
        }, 60000).unref?.();
    });
}

module.exports = { register, restaurer, resume, actualiser, _test: { supprime, etats, rafales, sansPause: () => { pause = async () => { }; } } };
