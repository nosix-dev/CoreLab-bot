'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Suivi des invitations — API du dashboard web (page Suivi › Invitations).
// Routes : /api/guilds/:id/invites[...] (branchées dans webDashboard.js).
//
//   GET    /invites                 vue d'ensemble : réglages, état du bot, compteurs, courbe 30 jours, top 5, codes
//   PUT    /invites/settings        { enabled?, channelId?, announce?, minAccountDays?, removeOnDrop? }
//   GET    /invites/leaderboard     ?page=&limit=   classement des invitants
//   GET    /invites/recent          ?page=&limit=   dernières arrivées suivies
//   GET    /invites/member/:id      fiche d'un membre (compteurs, rang, prochain palier, qui l'a invité, ses invités)
//   POST   /invites/tiers           { invites, roleId }   ajouter / modifier un palier
//   DELETE /invites/tiers/:roleId   retirer un palier
//   POST   /invites/bonus           { userId, amount }    invitations bonus (négatif pour retirer)
//   POST   /invites/reset           { confirm: true, userId? }   remise à zéro d'un membre ou de tout le serveur
//
// Les mêmes données et les mêmes règles que la commande /invites (commands/invites.js) : le stockage est
// core/inviteStore.js et la détection handlers/inviteTracker.js. Les droits (lecture / écriture) sont gérés
// en amont par webDashboard.js (page « invites »).
// ─────────────────────────────────────────────────────────────────────────

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const store = require('./inviteStore');
const tracker = require('../handlers/inviteTracker');

const JOURS_COURBE = 30;
const ID = /^\d{17,20}$/;
const entier = v => (typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^-?\d+$/.test(v.trim()));

function roleProblem(guild, role, executor) {
    try { return require('../commands/roleMenu').roleProblem(guild, role, executor); } catch { return null; }
}

// ── Profils (nom + avatar) ──────────────────────────────────────────────
function profilesDe(client, guild) {
    const memo = new Map();
    return async function profil(id) {
        if (!id) return null;
        id = String(id);
        if (memo.has(id)) return memo.get(id);
        const p = (async () => {
            const m = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
            if (m) {
                return { id, name: m.displayName, username: m.user.username, avatar: m.displayAvatarURL({ extension: 'png', size: 64 }), present: true, bot: !!m.user.bot };
            }
            const u = client.users.cache.get(id) || await client.users.fetch(id).catch(() => null);
            if (u) return { id, name: u.globalName || u.username, username: u.username, avatar: u.displayAvatarURL({ extension: 'png', size: 64 }), present: false, bot: !!u.bot };
            return { id, name: id, username: null, avatar: '', present: false, bot: false };
        })();
        memo.set(id, p);
        return p;
    };
}

// ── Réglages ────────────────────────────────────────────────────────────
const defauts = () => ({ enabled: false, channelId: null, announce: false, minAccountDays: 3, removeOnDrop: false, tiers: [] });

function configPublique(guild) {
    const c = store.cfg(guild.id) || defauts();
    const paliers = store.cfg(guild.id) ? store.paliersTries(guild.id) : [];
    return {
        enabled: !!c.enabled,
        channelId: c.channelId || null,
        announce: !!c.announce,
        minAccountDays: Number(c.minAccountDays) || 0,
        removeOnDrop: !!c.removeOnDrop,
        tiers: paliers.map(p => {
            const role = guild.roles.cache.get(p.roleId);
            return {
                invites: p.invites,
                roleId: p.roleId,
                roleName: role ? role.name : null,
                color: role && role.color ? '#' + role.color.toString(16).padStart(6, '0') : null,
                problem: role ? (roleProblem(guild, role) || null) : 'rôle supprimé',
            };
        }),
        maxTiers: store.MAX_PALIERS,
    };
}

function etatBot(guild) {
    const me = guild.members.me;
    return {
        canTrack: tracker.peutSuivre(guild),
        canManageRoles: !!me?.permissions.has(PermissionFlagsBits.ManageRoles),
    };
}

function ligneClassement(l, rang, profil) {
    return { rank: rang, user: profil, total: l.total, presents: l.presents, partis: l.partis, faux: l.faux, bonus: l.bonus };
}

function ligneArrivee(l, profilMembre, profilInvitant) {
    return {
        user: profilMembre,
        inviter: profilInvitant,
        kind: l.kind,
        code: l.code || null,
        joinedAt: l.joined_at,
        leftAt: l.left_at || null,
        fake: !!l.fake,
        rejoins: l.rejoins || 0,
    };
}

const entierBorne = (v, def, min, max) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
};

// ── Lectures ────────────────────────────────────────────────────────────
async function vue({ client, guild }) {
    const profil = profilesDe(client, guild);
    const resume = store.resumeServeur(guild.id);
    const nbInvitants = store.nombreInvitants(guild.id);

    // Courbe : un point par jour (UTC) sur les 30 derniers jours, jours vides compris
    const debut = Date.now() - (JOURS_COURBE - 1) * 86_400_000;
    const brut = new Map(store.serieArrivees(guild.id, Math.floor(debut / 86_400_000) * 86_400_000).map(x => [x.jour, x]));
    const serie = [];
    for (let i = JOURS_COURBE - 1; i >= 0; i--) {
        const jour = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
        const x = brut.get(jour);
        serie.push({ day: jour, valid: x ? x.valides : 0, fake: x ? x.faux : 0 });
    }

    const top = store.top(guild.id, 5, 0);
    const topProfils = await Promise.all(top.map(l => profil(l.userId)));
    const codes = store.codesPopulaires(guild.id, 8);
    const codesProfils = await Promise.all(codes.map(c => profil(c.inviterId)));

    return {
        config: configPublique(guild),
        bot: etatBot(guild),
        summary: {
            tracked: resume.suivis, present: resume.presents, left: resume.partis, fake: resume.faux,
            vanity: resume.vanity, unknown: resume.inconnus, inviters: nbInvitants,
        },
        series: serie,
        top: top.map((l, i) => ligneClassement(l, i + 1, topProfils[i])),
        codes: codes.map((c, i) => ({ code: c.code, uses: c.uses, present: c.presents, inviter: codesProfils[i] })),
    };
}

async function classement({ client, guild, url }) {
    const profil = profilesDe(client, guild);
    const limite = entierBorne(url.searchParams.get('limit'), 10, 5, 50);
    const total = store.nombreInvitants(guild.id);
    const pages = Math.max(1, Math.ceil(total / limite));
    const page = Math.min(entierBorne(url.searchParams.get('page'), 1, 1, 100000), pages);
    const lignes = total ? store.top(guild.id, limite, (page - 1) * limite) : [];
    const profils = await Promise.all(lignes.map(l => profil(l.userId)));
    return { page, pages, total, limit: limite, rows: lignes.map((l, i) => ligneClassement(l, (page - 1) * limite + i + 1, profils[i])) };
}

async function recentes({ client, guild, url }) {
    const profil = profilesDe(client, guild);
    const limite = entierBorne(url.searchParams.get('limit'), 15, 5, 50);
    const total = store.resumeServeur(guild.id).suivis;
    const pages = Math.max(1, Math.ceil(total / limite));
    const page = Math.min(entierBorne(url.searchParams.get('page'), 1, 1, 100000), pages);
    const lignes = total ? store.recentes(guild.id, limite, (page - 1) * limite) : [];
    const rows = await Promise.all(lignes.map(async l => ligneArrivee(l, await profil(l.user_id), await profil(l.inviter_id))));
    return { page, pages, total, limit: limite, rows };
}

async function fiche({ client, guild }, userId) {
    if (!ID.test(userId)) return { status: 400, body: { error: 'invalid' } };
    const profil = profilesDe(client, guild);
    const p = await profil(userId);
    if (p.bot) return { status: 400, body: { error: 'bot', reason: 'Les bots ne sont pas comptés.' } };
    const st = store.stats(guild.id, userId);
    const suivant = store.paliersTries(guild.id).find(t => t.invites > st.total) || null;
    const role = suivant ? guild.roles.cache.get(suivant.roleId) : null;
    const arr = store.arrivee(guild.id, userId);
    const { lignes, total } = store.invites(guild.id, userId, 20);
    const invites = await Promise.all(lignes.map(async l => ({
        user: await profil(l.user_id), joinedAt: l.joined_at, leftAt: l.left_at || null, fake: !!l.fake, code: l.code || null,
    })));
    return {
        status: 200,
        body: {
            user: p,
            stats: st,
            rank: st.total > 0 ? store.rang(guild.id, st.total) : null,
            ranked: store.nombreInvitants(guild.id),
            nextTier: suivant ? { invites: suivant.invites, roleId: suivant.roleId, roleName: role ? role.name : null, missing: suivant.invites - st.total } : null,
            joined: arr ? { kind: arr.kind, code: arr.code || null, joinedAt: arr.joined_at, leftAt: arr.left_at || null, fake: !!arr.fake, rejoins: arr.rejoins || 0, inviter: await profil(arr.inviter_id) } : null,
            invited: invites,
            invitedTotal: total,
        },
    };
}

// ── Écritures ───────────────────────────────────────────────────────────
async function reglages({ guild, req, readBody, sess }) {
    let b;
    try { b = await readBody(req, 4000); } catch { return { status: 400, body: { error: 'invalid' } }; }
    b = b && typeof b === 'object' ? b : {};
    const c = store.cfg(guild.id, true);
    const notes = [];
    const err = (field, reason) => ({ status: 400, body: { error: 'invalid', field, reason } });

    for (const k of ['enabled', 'announce', 'removeOnDrop']) {
        if (k in b && typeof b[k] !== 'boolean') return err(k, 'Valeur oui/non attendue.');
    }
    if ('minAccountDays' in b) {
        if (!entier(b.minAccountDays) || Number(b.minAccountDays) < 0 || Number(b.minAccountDays) > 365) return err('minAccountDays', 'Un nombre de jours entre 0 et 365 est attendu.');
    }
    let salon = null;
    if ('channelId' in b && b.channelId) {
        if (!ID.test(String(b.channelId))) return err('channelId', 'Salon invalide.');
        salon = guild.channels.cache.get(String(b.channelId));
        if (!salon || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(salon.type)) return err('channelId', 'Ce salon est introuvable ou n’est pas un salon textuel.');
        const perms = salon.permissionsFor(guild.members.me);
        if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.SendMessages)) {
            notes.push(`Je ne peux pas écrire dans #${salon.name} : donne-moi « Voir le salon » et « Envoyer des messages ».`);
        }
    }

    const avant = { enabled: c.enabled, channelId: c.channelId, announce: c.announce, minAccountDays: c.minAccountDays, removeOnDrop: c.removeOnDrop };
    if ('channelId' in b) {
        c.channelId = salon ? salon.id : null;
        if (salon && !('announce' in b)) c.announce = true; // choisir un salon = vouloir des annonces (comme /invites settings)
    }
    if ('announce' in b) c.announce = b.announce;
    if ('minAccountDays' in b) c.minAccountDays = Number(b.minAccountDays);
    if ('removeOnDrop' in b) c.removeOnDrop = b.removeOnDrop;
    if ('enabled' in b) c.enabled = b.enabled;
    if (c.announce && !c.channelId) notes.push('Choisis aussi un salon, sinon rien ne sera annoncé.');
    store.sauverCfg();

    if ('enabled' in b && b.enabled !== avant.enabled) {
        if (b.enabled) {
            const ok = await tracker.rafraichir(guild);
            if (!ok) notes.push('Je ne peux pas lire les invitations du serveur : il me faut la permission « Gérer le serveur ». Sans elle, personne ne sera attribué.');
        } else {
            tracker.oublier(guild.id);
        }
    }
    const apres = { enabled: c.enabled, channelId: c.channelId, announce: c.announce, minAccountDays: c.minAccountDays, removeOnDrop: c.removeOnDrop };
    if (JSON.stringify(avant) !== JSON.stringify(apres)) {
        console.log(`[WebDashboard] ${sess.user.username} a modifié le suivi des invitations sur ${guild.name}`);
    }
    return { status: 200, body: { ok: true, config: configPublique(guild), bot: etatBot(guild), warnings: notes } };
}

async function ajouterPalier({ guild, req, readBody, sess }) {
    let b;
    try { b = await readBody(req, 2000); } catch { return { status: 400, body: { error: 'invalid' } }; }
    if (!entier(b?.invites) || Number(b.invites) < 1 || Number(b.invites) > 100000) return { status: 400, body: { error: 'invalid', field: 'invites', reason: 'Un nombre d’invitations entre 1 et 100 000 est attendu.' } };
    if (!ID.test(String(b?.roleId || ''))) return { status: 400, body: { error: 'invalid', field: 'roleId', reason: 'Choisis un rôle.' } };
    const invitations = Number(b.invites);
    const role = guild.roles.cache.get(String(b.roleId));
    if (!role) return { status: 400, body: { error: 'role', reason: 'Rôle introuvable sur ce serveur.' } };
    const executeur = await guild.members.fetch(sess.user.id).catch(() => null);
    const probleme = roleProblem(guild, role, executeur);
    if (probleme) return { status: 400, body: { error: 'role', reason: `Ce rôle ne peut pas servir de récompense : ${probleme}.` } };

    const c = store.cfg(guild.id, true);
    const existant = c.tiers.find(t => t.roleId === role.id);
    if (existant) existant.invites = invitations;
    else if (c.tiers.length >= store.MAX_PALIERS) return { status: 400, body: { error: 'max_tiers', reason: `Maximum ${store.MAX_PALIERS} paliers.` } };
    else c.tiers.push({ invites: invitations, roleId: role.id });
    store.sauverCfg();
    if (c.enabled) tracker.appliquerATous(guild).catch(e => console.error('[Invitations] application des paliers :', e.message));
    console.log(`[WebDashboard] ${sess.user.username} a ${existant ? 'modifié' : 'ajouté'} un palier d'invitations (${invitations}) sur ${guild.name}`);
    return { status: 200, body: { ok: true, updated: !!existant, config: configPublique(guild) } };
}

function retirerPalier({ guild, sess }, roleId) {
    const c = store.cfg(guild.id);
    if (!ID.test(roleId) || !c?.tiers.some(t => t.roleId === roleId)) return { status: 404, body: { error: 'not_found' } };
    c.tiers = c.tiers.filter(t => t.roleId !== roleId);
    store.sauverCfg();
    console.log(`[WebDashboard] ${sess.user.username} a retiré un palier d'invitations sur ${guild.name}`);
    return { status: 200, body: { ok: true, config: configPublique(guild) } };
}

async function bonus({ client, guild, req, readBody, sess }) {
    let b;
    try { b = await readBody(req, 2000); } catch { return { status: 400, body: { error: 'invalid' } }; }
    const userId = String(b?.userId || '');
    if (!ID.test(userId)) return { status: 400, body: { error: 'invalid', field: 'userId', reason: 'Membre invalide.' } };
    if (!entier(b?.amount) || Number(b.amount) === 0 || Math.abs(Number(b.amount)) > 10000) return { status: 400, body: { error: 'invalid', field: 'amount', reason: 'Un nombre non nul entre -10 000 et 10 000 est attendu.' } };
    const profil = await profilesDe(client, guild)(userId);
    if (profil.bot) return { status: 400, body: { error: 'bot', reason: 'Les bots ne sont pas comptés.' } };
    const nombre = Number(b.amount);
    const nouveau = store.ajouterBonus(guild.id, userId, nombre);
    const st = store.stats(guild.id, userId);
    const obtenus = await tracker.appliquerRecompenses(guild, userId).catch(() => []);
    console.log(`[WebDashboard] ${sess.user.username} a ${nombre > 0 ? 'ajouté' : 'retiré'} ${Math.abs(nombre)} invitation(s) bonus à ${profil.username || userId} sur ${guild.name}`);
    return { status: 200, body: { ok: true, bonus: nouveau, stats: st, tiersGranted: obtenus.map(p => ({ invites: p.invites, roleId: p.roleId })) } };
}

async function reinitialiser({ guild, req, readBody, sess }) {
    let b;
    try { b = await readBody(req, 2000); } catch { return { status: 400, body: { error: 'invalid' } }; }
    if (b?.confirm !== true) return { status: 400, body: { error: 'confirm_required', reason: 'Confirmation requise (action irréversible).' } };
    const userId = b.userId ? String(b.userId) : null;
    if (userId && !ID.test(userId)) return { status: 400, body: { error: 'invalid', field: 'userId' } };
    store.reinitialiser(guild.id, userId);
    console.log(`[WebDashboard] ${sess.user.username} a remis à zéro les invitations ${userId ? `de ${userId}` : 'du serveur'} sur ${guild.name}`);
    return { status: 200, body: { ok: true } };
}

// ── Routage ─────────────────────────────────────────────────────────────
async function handle(ctx) {
    const { req, J } = ctx;
    const rest = String(ctx.rest || '').replace(/\/+$/, '');
    const m = req.method;
    const url = ctx.url;
    const sortie = r => J(r.status, r.body);
    try {
        if (rest === '') return m === 'GET' ? J(200, await vue(ctx)) : J(405, { error: 'method' });
        if (rest === '/settings') return (m === 'PUT' || m === 'PATCH') ? sortie(await reglages(ctx)) : J(405, { error: 'method' });
        if (rest === '/leaderboard') return m === 'GET' ? J(200, await classement({ ...ctx, url })) : J(405, { error: 'method' });
        if (rest === '/recent') return m === 'GET' ? J(200, await recentes({ ...ctx, url })) : J(405, { error: 'method' });
        if (rest === '/tiers') return m === 'POST' ? sortie(await ajouterPalier(ctx)) : J(405, { error: 'method' });
        if (rest === '/bonus') return m === 'POST' ? sortie(await bonus(ctx)) : J(405, { error: 'method' });
        if (rest === '/reset') return m === 'POST' ? sortie(await reinitialiser(ctx)) : J(405, { error: 'method' });
        const mm = rest.match(/^\/member\/(\d+)$/);
        if (mm) return m === 'GET' ? sortie(await fiche(ctx, mm[1])) : J(405, { error: 'method' });
        const tm = rest.match(/^\/tiers\/(\d+)$/);
        if (tm) return m === 'DELETE' ? sortie(retirerPalier(ctx, tm[1])) : J(405, { error: 'method' });
        return J(404, { error: 'not_found' });
    } catch (e) {
        console.error('[WebDashboard] invitations :', e.message);
        return J(500, { error: 'invites' });
    }
}

module.exports = { handle };
