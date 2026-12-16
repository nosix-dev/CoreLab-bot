'use strict';
// API « Ma Flamme » du CoreBoard : mêmes règles que /flamme sur Discord.
const F = require('./flamme');
const { carte } = require('./flammeImage');
const { FLAMME: C } = require('./flammeConstants');

const jour = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(t);
const ERREURS = {
    missing: 'Allume d’abord ta flamme.', exists: 'Tu as déjà une flamme.', limit: 'Limite du jour atteinte.',
    daily: 'Déjà fait aujourd’hui, reviens demain.', cooldown: 'Patiente encore un peu.',
    buches: 'Pas assez de bûches.', pieces: 'Pas assez de pièces.', cristaux: 'Tu n’as pas de cristal.',
    boost: 'Un cristal est déjà actif.', niveau: `Il faut le niveau ${C.VOIE_NIVEAU}.`, voie: 'Tu as déjà choisi ta voie.',
};
const liste = o => Object.entries(o).map(([cle, v]) => ({ cle, ...v }));

function etat(id) {
    const base = { temperaments: C.TEMPERAMENTS };
    if (!F.get(id)) return { ...base, flamme: null };
    const q = F.quetes(id), f = q.f, niveau = F.niveauDe(f.xp);
    const reste = (cle, ms) => Math.max(0, (f.derniers[cle] || 0) + ms - Date.now());
    return {
        ...base,
        flamme: {
            nom: f.nom, stade: F.stadeDe(f).nom, niveau, xp: f.xp, xpBas: F.xpPour(niveau), xpHaut: F.xpPour(niveau + 1),
            pieces: f.pieces, buches: f.buches, cristaux: f.cristaux, jokers: f.jokers, serie: f.serie,
            meilleureSerie: f.meilleureSerie, humeur: f.humeur, temperament: f.temperament, boost: f.boost,
            voie: f.voie ? C.VOIES[f.voie].nom : null, duels: f.duelsGagnes || 0, badges: F.badges(f),
        },
        image: `data:image/webp;base64,${carte(f).toString('base64')}`,
        quetes: q.liste,
        lieux: liste(C.LIEUX),
        boutique: liste(C.BOUTIQUE).map(a => ({ ...a, possede: f.decors.includes(a.cle) })),
        voies: !f.voie && niveau >= C.VOIE_NIVEAU ? liste(C.VOIES) : [],
        expedition: f.expedition ? { nom: C.LIEUX[f.expedition.lieu].nom, reste: Math.max(0, f.expedition.fin - Date.now()) } : null,
        attentes: {
            nourrir: reste('nourrir', C.NOURRIR.cooldown), caresser: reste('caresser', C.CARESSER.cooldown),
            cueillir: reste('cueillir', C.CUEILLIR_MS), foyer: reste('foyer', C.FOYER_MS),
        },
        coffre: !f.jour.compteurs.coffre,
        daily: !f.derniers.daily || jour(f.derniers.daily) !== jour(Date.now()),
    };
}

function executer(id, { act, arg, nom }) {
    const choix = { acheter: C.BOUTIQUE, partir: C.LIEUX, voie: C.VOIES }[act];
    if (choix && !Object.hasOwn(choix, arg)) return { ok: false };
    if (act === 'creer') return F.creer(id, nom, arg);
    if (act === 'acheter') return F.acheter(id, arg);
    if (act === 'partir' || act === 'rapatrier') return F.expedition(id, arg);
    if (act === 'voie') return F.choisirVoie(id, arg);
    if (act === 'cristal') return F.utiliserCristal(id);
    if (['nourrir', 'caresser', 'daily', 'coffre', 'foyer', 'cueillir'].includes(act)) return F[act](id);
    return { ok: false };
}

function jouer(id, corps) {
    const r = executer(id, corps || {});
    const gains = [r.xp && `+${r.xp} XP`, r.pieces && `+${r.pieces} pièces`, r.buches && `+${r.buches} bûches`,
        r.cristaux && `+${r.cristaux} cristal`, r.doree && `braise dorée +${r.doree}`, r.evolution && `évolution : ${r.evolution.nom} !`];
    const message = r.ok ? gains.filter(Boolean).join(' · ') || 'C’est fait.' : ERREURS[r.reason] || 'Action impossible.';
    return { ok: Boolean(r.ok), message, etat: etat(id) };
}

module.exports = { etat, jouer };
