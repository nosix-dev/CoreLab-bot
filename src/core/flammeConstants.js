'use strict';

module.exports.FLAMME = {
    TEMPERAMENTS: ['Vive', 'Calme', 'Sauvage', 'Curieuse'],
    NOM_MAX: 24,
    NIVEAU_MAX: 100,
    // Stades atteints à partir d'un niveau
    STADES: [
        { num: 1, nom: 'Étincelle', niveau: 1 },
        { num: 2, nom: 'Flammèche', niveau: 5 },
        { num: 3, nom: 'Flamme', niveau: 15 },
        { num: 4, nom: 'Brasier', niveau: 30 },
        { num: 5, nom: 'Nova', niveau: 60 },
    ],
    VOIES: {
        braise: { nom: 'Braise', desc: '+10 % de pièces', couleur: '#ff4d2e' },
        lumiere: { nom: 'Lumière', desc: 'braises dorées deux fois plus fréquentes', couleur: '#ffd23f' },
        cendre: { nom: 'Cendre', desc: '+10 % d’XP', couleur: '#b9a7ff' },
    },
    VOIE_NIVEAU: 25,
    DEPART: { pieces: 50, buches: 10, cristaux: 1 },
    NOURRIR: { cooldown: 60_000, parJour: 30, xp: 18, humeur: 4, crepite: 0.10, mult: 4, doree: 0.03, piecesDorees: 10 },
    CARESSER: { cooldown: 2 * 60_000, parJour: 20, humeur: 8, pieces: 1 },
    // XP gagnée par soin (nourrir : voir NOURRIR.xp)
    XP: { caresser: 5, daily: 30, coffre: 15, cueillir: 10, foyer: 10 },
    FOYER_MS: 60 * 60_000,
    CUEILLIR_MS: 3 * 60 * 60_000,
    SOUFFLE_HUMEUR: 15,
    DUEL_MAX: 500,
    GAINS: { messagePieces: 2, messageCooldown: 60_000, messagePlafond: 40, vocalPieces: 5, vocalIntervalle: 5 * 60_000, vocalPlafond: 50 },
    BOUTIQUE: {
        buches: { nom: '5 bûches', prix: 40 },
        cristal: { nom: 'Cristal (XP ×2 sur la prochaine bûche)', prix: 60 },
        joker: { nom: 'Joker de série', prix: 150 },
        nuit: { nom: 'Décor « Nuit étoilée »', prix: 300, decor: true },
        foret: { nom: 'Décor « Forêt »', prix: 300, decor: true },
        aurore: { nom: 'Décor « Aurore »', prix: 500, decor: true },
    },
    LIEUX: {
        clairiere: { nom: 'Clairière', heures: 1, pieces: 20, buches: 3, xp: 30 },
        grotte: { nom: 'Grotte', heures: 6, pieces: 90, buches: 8, xp: 120 },
        givre: { nom: 'Pics gelés', heures: 24, pieces: 300, buches: 20, xp: 400 },
    },
    QUETES: [
        { id: 'nourrir', texte: 'Nourrir ta flamme 3 fois', but: 3, pieces: 30 },
        { id: 'caresser', texte: 'Caresser ta flamme 2 fois', but: 2, pieces: 20 },
        { id: 'cueillir', texte: 'Cueillir des ressources', but: 1, pieces: 25 },
        { id: 'messages', texte: 'Écrire 10 messages', but: 10, pieces: 30 },
        { id: 'foyer', texte: 'Visiter le foyer', but: 1, pieces: 20 },
    ],
};
