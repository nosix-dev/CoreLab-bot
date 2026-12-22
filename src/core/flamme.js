'use strict';

const { stockage, persister, chargerDonnees } = require('./data');
const { FICHIERS } = require('./constants');
const { FLAMME: C } = require('./flammeConstants');

if (!stockage.flammes || typeof stockage.flammes !== 'object') stockage.flammes = {};
const save = () => persister('flammes');

const jour = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d);
const ecartJours = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const rnd = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const fail = (reason, extra) => ({ ok: false, reason, ...extra });

// XP totale nécessaire pour atteindre un niveau
const xpPour = niveau => (niveau - 1) * 100 + 10 * (niveau - 1) * (niveau - 2);
function niveauDe(xp) {
    let n = 1;
    while (n < C.NIVEAU_MAX && xp >= xpPour(n + 1)) n++;
    return n;
}
// Avancée (0 à 100) vers le niveau suivant
function progression(xp) {
    const n = niveauDe(xp);
    if (n >= C.NIVEAU_MAX) return 100;
    return Math.max(0, Math.min(100, Math.floor((xp - xpPour(n)) / (xpPour(n + 1) - xpPour(n)) * 100)));
}
const stadeDe = f => [...C.STADES].reverse().find(s => niveauDe(f.xp) >= s.niveau);

function nouvelle(nom, temperament) {
    return {
        nom, temperament, xp: 0, humeur: 80, ...C.DEPART, jokers: 0, serie: 0, meilleureSerie: 0,
        voie: null, decor: null, decors: [], boost: false, duelsGagnes: 0, nourries: 0,
        derniers: {}, jour: null, expedition: null, humeurMaj: Date.now(), creeLe: new Date().toISOString(),
    };
}

// Reprend une seule fois les anciennes mascottes pour que personne ne perde sa progression.
(function migrer() {
    const anciens = chargerDonnees(FICHIERS.DIAMANTS, {});
    const temper = { Vif: 'Vive', Calme: 'Calme', Sauvage: 'Sauvage', Curieux: 'Curieuse' };
    let n = 0;
    for (const [id, d] of Object.entries(anciens || {})) {
        if (stockage.flammes[id]) continue;
        stockage.flammes[id] = Object.assign(nouvelle(d.name || 'Flamme', temper[d.temperament] || 'Vive'), {
            xp: d.xp || 0, pieces: d.gems || 0, buches: d.carbon || 0, jokers: d.jokers || 0,
            serie: d.streak || 0, meilleureSerie: d.streak || 0,
            derniers: d.lastDaily ? { daily: Date.parse(d.lastDaily) } : {},
        });
        n++;
    }
    if (n) { save(); console.log(`[Flamme] ${n} ancienne(s) mascotte(s) convertie(s).`); }
})();

function get(userId) {
    const f = stockage.flammes[String(userId)];
    if (!f) return null;
    if (!f.jour || f.jour.date !== jour()) {
        f.jour = { date: jour(), compteurs: {}, quetes: [], serveurs: {} };
    }
    // La flamme perd 1 point d'humeur toutes les 2 h sans soin, sans jamais mourir.
    const pertes = Math.floor((Date.now() - f.humeurMaj) / 7_200_000);
    if (pertes > 0) { f.humeur = Math.max(0, f.humeur - pertes); f.humeurMaj += pertes * 7_200_000; }
    return f;
}

function creer(userId, nom, temperament) {
    if (get(userId)) return fail('exists');
    const propre = String(nom || '').trim().slice(0, C.NOM_MAX);
    if (!propre || !C.TEMPERAMENTS.includes(temperament)) return fail('invalid');
    stockage.flammes[String(userId)] = nouvelle(propre, temperament);
    save();
    return { ok: true, f: get(userId) };
}

const attente = (f, cle, ms) => Math.max(0, (f.derniers[cle] || 0) + ms - Date.now());
const compte = (f, cle) => f.jour.compteurs[cle] || 0;
const noter = (f, cle) => { f.jour.compteurs[cle] = compte(f, cle) + 1; };
const gagner = (f, pieces) => {
    const total = Math.round(pieces * (f.voie === 'braise' ? 1.1 : 1));
    f.pieces += total;
    return total;
};
function ajouterXp(f, xp) {
    const avant = stadeDe(f).num;
    const total = Math.round(xp * (f.voie === 'cendre' ? 1.1 : 1));
    f.xp += total;
    const stade = stadeDe(f);
    return { xp: total, evolution: stade.num > avant ? stade : null };
}

// Enveloppe commune : charge, vérifie, exécute, enregistre
function action(userId, fn) {
    const f = get(userId);
    if (!f) return fail('missing');
    const r = fn(f);
    if (r.ok) save();
    return { f, ...r };
}

const nourrir = id => action(id, f => {
    const N = C.NOURRIR;
    const reste = attente(f, 'nourrir', N.cooldown);
    if (reste) return fail('cooldown', { reste });
    if (compte(f, 'nourrir') >= N.parJour) return fail('limit');
    if (f.buches < 1) return fail('buches');
    f.buches--; f.nourries++; f.derniers.nourrir = Date.now(); noter(f, 'nourrir');
    const crepite = Math.random() < N.crepite;
    let xp = N.xp * (crepite ? N.mult : 1);
    if (f.boost) { xp *= 2; f.boost = false; }
    const doree = Math.random() < N.doree * (f.voie === 'lumiere' ? 2 : 1) ? gagner(f, N.piecesDorees) : 0;
    f.humeur = Math.min(100, f.humeur + N.humeur);
    return { ok: true, crepite, doree, ...ajouterXp(f, xp) };
});

const caresser = id => action(id, f => {
    const K = C.CARESSER;
    const reste = attente(f, 'caresser', K.cooldown);
    if (reste) return fail('cooldown', { reste });
    if (compte(f, 'caresser') >= K.parJour) return fail('limit');
    f.derniers.caresser = Date.now(); noter(f, 'caresser');
    f.humeur = Math.min(100, f.humeur + K.humeur);
    return { ok: true, pieces: gagner(f, K.pieces), ...ajouterXp(f, C.XP.caresser) };
});

const daily = id => action(id, f => {
    const dernier = f.derniers.daily ? jour(new Date(f.derniers.daily)) : null;
    const ecart = dernier ? ecartJours(dernier, jour()) : null;
    if (ecart === 0) return fail('daily');
    const manques = ecart === null ? 0 : ecart - 1;
    let jokersUtilises = 0;
    if (manques > 0 && f.jokers >= manques) { f.jokers -= manques; jokersUtilises = manques; }
    f.serie = dernier && (manques === 0 || jokersUtilises) ? f.serie + 1 : 1;
    f.meilleureSerie = Math.max(f.meilleureSerie, f.serie);
    if (f.serie % 7 === 0) f.jokers++;
    f.derniers.daily = Date.now();
    f.buches += 5;
    return { ok: true, jokersUtilises, pieces: gagner(f, 25 + Math.min(50, f.serie * 5)), ...ajouterXp(f, C.XP.daily) };
});

const coffre = id => action(id, f => {
    if (compte(f, 'coffre')) return fail('daily');
    noter(f, 'coffre');
    const buches = rnd(2, 8), cristaux = Math.random() < 0.15 ? 1 : 0;
    f.buches += buches; f.cristaux += cristaux;
    return { ok: true, buches, cristaux, pieces: gagner(f, rnd(20, 80)), ...ajouterXp(f, C.XP.coffre) };
});

const foyer = id => action(id, f => {
    const reste = attente(f, 'foyer', C.FOYER_MS);
    if (reste) return fail('cooldown', { reste });
    f.derniers.foyer = Date.now(); noter(f, 'foyer');
    const tirage = Math.random();
    if (tirage < 0.45) return { ok: true, pieces: gagner(f, rnd(10, 30)), ...ajouterXp(f, C.XP.foyer) };
    if (tirage < 0.8) { const buches = rnd(1, 4); f.buches += buches; return { ok: true, buches, ...ajouterXp(f, C.XP.foyer) }; }
    return { ok: true, ...ajouterXp(f, C.XP.foyer + rnd(20, 60)) };
});

const cueillir = id => action(id, f => {
    const reste = attente(f, 'cueillir', C.CUEILLIR_MS);
    if (reste) return fail('cooldown', { reste });
    f.derniers.cueillir = Date.now(); noter(f, 'cueillir');
    const buches = rnd(3, 7);
    f.buches += buches;
    return { ok: true, buches, ...ajouterXp(f, C.XP.cueillir) };
});

// Les 3 quêtes du jour et leur avancement, sans rien payer
function quetesDuJour(f) {
    const debut = Math.floor(Date.parse(jour()) / 86_400_000) % C.QUETES.length;
    return [0, 1, 2].map(i => C.QUETES[(debut + i) % C.QUETES.length])
        .map(q => ({ ...q, fait: Math.min(q.but, compte(f, q.id)) }));
}

// Trois quêtes par jour, payées automatiquement à la consultation
const quetes = id => action(id, f => {
    let gain = 0;
    const liste = quetesDuJour(f);
    for (const q of liste) {
        if (q.fait >= q.but && !f.jour.quetes.includes(q.id)) { f.jour.quetes.push(q.id); gain += gagner(f, q.pieces); }
    }
    return { ok: true, liste, gain };
});

const acheter = (id, article) => action(id, f => {
    const a = C.BOUTIQUE[article];
    if (!a) return fail('invalid');
    if (a.decor && f.decors.includes(article)) { f.decor = article; return { ok: true, a, equipe: true }; }
    if (f.pieces < a.prix) return fail('pieces');
    f.pieces -= a.prix;
    if (a.decor) { f.decors.push(article); f.decor = article; }
    else if (article === 'buches') f.buches += 5;
    else if (article === 'cristal') f.cristaux++;
    else f.jokers++;
    return { ok: true, a };
});

const utiliserCristal = id => action(id, f => {
    if (f.boost) return fail('boost');
    if (f.cristaux < 1) return fail('cristaux');
    f.cristaux--; f.boost = true;
    return { ok: true };
});

const expedition = (id, lieu) => action(id, f => {
    const e = f.expedition;
    if (e) {
        if (Date.now() < e.fin) return fail('cooldown', { reste: e.fin - Date.now() });
        const l = C.LIEUX[e.lieu];
        f.expedition = null;
        f.buches += l.buches;
        return { ok: true, retour: l, pieces: gagner(f, l.pieces), ...ajouterXp(f, l.xp) };
    }
    const l = C.LIEUX[lieu];
    if (!l) return fail('lieu');
    f.expedition = { lieu, fin: Date.now() + l.heures * 3_600_000 };
    return { ok: true, depart: l };
});

const choisirVoie = (id, voie) => action(id, f => {
    if (niveauDe(f.xp) < C.VOIE_NIVEAU) return fail('niveau');
    if (f.voie) return fail('voie');
    if (!C.VOIES[voie]) return fail('invalid');
    f.voie = voie;
    return { ok: true };
});

const renommer = (id, nom) => action(id, f => {
    const propre = String(nom || '').trim().slice(0, C.NOM_MAX);
    if (!propre) return fail('invalid');
    f.nom = propre;
    return { ok: true };
});

function offrir(deId, versId, quantite) {
    const a = get(deId), b = get(versId);
    if (!a || !b) return fail('missing');
    if (!Number.isInteger(quantite) || quantite < 1 || a.buches < quantite) return fail('buches');
    a.buches -= quantite; b.buches += quantite; save();
    return { ok: true };
}

function souffle(deId, versId) {
    const a = get(deId), b = get(versId);
    if (!a || !b) return fail('missing');
    if (compte(a, 'souffle')) return fail('daily');
    noter(a, 'souffle');
    b.humeur = Math.min(100, b.humeur + C.SOUFFLE_HUMEUR); save();
    return { ok: true };
}

function duel(aId, bId, mise) {
    const a = get(aId), b = get(bId);
    if (!a || !b) return fail('missing');
    if (a.pieces < mise || b.pieces < mise) return fail('pieces');
    const force = f => niveauDe(f.xp) + f.humeur / 10 + Math.random() * 20;
    const aGagne = force(a) >= force(b);
    const [g, p] = aGagne ? [a, b] : [b, a];
    g.pieces += mise; p.pieces -= mise; g.duelsGagnes++; save();
    return { ok: true, gagnant: aGagne ? aId : bId };
}

// Gains par messages et vocal, plafonnés par serveur et par jour
function gainPassif(userId, guildId, type, montant, plafond, cooldown = 0) {
    const f = get(userId);
    if (!f) return;
    const s = f.jour.serveurs[guildId] ||= { message: 0, vocal: 0, dernier: 0 };
    if (type === 'message') {
        noter(f, 'messages');
        if (Date.now() - s.dernier < cooldown) return save();
        s.dernier = Date.now();
    }
    const credit = Math.min(montant, plafond - s[type]);
    if (credit > 0) { s[type] += credit; gagner(f, credit); }
    save();
}

function etincelle(userId, nomParDefaut) {
    if (!get(userId)) creer(userId, String(nomParDefaut || 'Flamme'), C.TEMPERAMENTS[rnd(0, 3)]);
    const f = get(userId);
    const buches = rnd(1, 3);
    f.buches += buches;
    const pieces = gagner(f, rnd(10, 25));
    save();
    return { buches, pieces };
}

function badges(f) {
    return [
        [f.nourries >= 1, '🪵 Première bûche'],
        [f.nourries >= 100, '🔥 Cent bûches'],
        [f.meilleureSerie >= 7, '📅 Une semaine de série'],
        [f.meilleureSerie >= 30, '🗓️ Un mois de série'],
        [f.duelsGagnes >= 10, '⚔️ Dix duels gagnés'],
        [stadeDe(f).num >= 4, '🌋 Brasier'],
        [stadeDe(f).num >= 5, '🌟 Nova'],
    ].filter(([ok]) => ok).map(([, nom]) => nom);
}

function classement(tri = 'xp', limite = 10) {
    return Object.entries(stockage.flammes)
        .map(([id, f]) => ({ id, f }))
        .sort((a, b) => (b.f[tri] || 0) - (a.f[tri] || 0) || b.f.xp - a.f.xp)
        .slice(0, limite);
}

module.exports = {
    get, creer, nourrir, caresser, daily, coffre, foyer, cueillir, quetes, acheter, utiliserCristal,
    expedition, choisirVoie, renommer, offrir, souffle, duel, gainPassif, etincelle, badges, classement,
    niveauDe, stadeDe, xpPour, quetesDuJour, progression,
};
