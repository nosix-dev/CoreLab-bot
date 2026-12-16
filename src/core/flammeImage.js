'use strict';

const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { FLAMME: C } = require('./flammeConstants');
const { niveauDe, stadeDe, xpPour, badges, quetesDuJour } = require('./flamme');

for (const [fichier, nom] of [['Inter-Black.otf', 'FlammeBlack'], ['Inter-Bold.otf', 'FlammeBold']]) {
    GlobalFonts.registerFromPath(path.join(__dirname, '..', 'assets', fichier), nom);
}

const ORANGE = '#e8510d', CLAIR = '#ff9b21', GRIS = '#8f9bb3';
const DECORS = {
    nuit: { nom: 'Étoilé', fond: '#090a1c' },
    foret: { nom: 'Forêt', fond: '#07120d' },
    aurore: { nom: 'Aurore', fond: '#0d0a19' },
};
const NB_BADGES = 7;

const rond = (ctx, x, y, w, h, r, couleur) => {
    ctx.fillStyle = couleur; ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
};
const disque = (ctx, x, y, r, couleur) => {
    ctx.fillStyle = couleur; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
};
const trait = (ctx, couleur, largeur, dessin) => {
    ctx.strokeStyle = couleur; ctx.lineWidth = largeur; ctx.lineCap = 'round';
    ctx.beginPath(); dessin(); ctx.stroke();
};
const texte = (ctx, t, x, y, taille, couleur = '#fff', police = 'FlammeBold') => {
    ctx.font = `${taille}px ${police}`; ctx.fillStyle = couleur; ctx.fillText(String(t), x, y);
};

function goutte(ctx, x, haut, bas, couleur) {
    const h = bas - haut, w = h * 0.31;
    ctx.fillStyle = couleur;
    ctx.beginPath();
    ctx.moveTo(x, haut);
    ctx.bezierCurveTo(x + w * 0.55, haut + h * 0.22, x + w, haut + h * 0.45, x + w, haut + h * 0.66);
    ctx.bezierCurveTo(x + w, haut + h * 0.89, x + w * 0.45, bas, x, bas);
    ctx.bezierCurveTo(x - w * 0.45, bas, x - w, haut + h * 0.89, x - w, haut + h * 0.66);
    ctx.bezierCurveTo(x - w, haut + h * 0.45, x - w * 0.55, haut + h * 0.22, x, haut);
    ctx.fill();
}

const humeurDe = h => h >= 75 ? { nom: 'Joyeuse', bouche: 1 } : h >= 50 ? { nom: 'Paisible', bouche: 0.5 }
    : h >= 25 ? { nom: 'Morose', bouche: 0 } : { nom: 'Triste', bouche: -1 };

function bouche(ctx, x, y, w, courbe, couleur, largeur) {
    trait(ctx, couleur, largeur, () => { ctx.moveTo(x - w, y); ctx.quadraticCurveTo(x, y + courbe * w, x + w, y); });
}

function mascotte(ctx, f, stade) {
    const bord = f.voie ? C.VOIES[f.voie].couleur : ORANGE;
    const lueur = ctx.createRadialGradient(225, 225, 20, 225, 225, 210);
    lueur.addColorStop(0, `${bord}99`); lueur.addColorStop(0.5, `${bord}40`); lueur.addColorStop(1, `${bord}00`);
    ctx.fillStyle = lueur; ctx.fillRect(0, 0, 450, 450);

    // La flamme grandit avec le stade
    const k = 1 + (stade.num - 1) * 0.13;
    ctx.save();
    ctx.translate(225, 245); ctx.scale(k, k);
    ctx.globalAlpha = f.humeur < 25 ? 0.65 : 1;
    goutte(ctx, 0, -48, 46, '#a83405');
    goutte(ctx, 0, -38, 42, bord);
    goutte(ctx, 0, -5, 40, '#ffc247');
    for (const x of [-8, 8]) {
        ctx.fillStyle = '#190a04'; ctx.beginPath(); ctx.ellipse(x, 13, 4, 5.5, 0, 0, Math.PI * 2); ctx.fill();
        disque(ctx, x + 1.3, 11, 1.4, '#fff');
    }
    bouche(ctx, 0, 26, 7, humeurDe(f.humeur).bouche, '#190a04', 2.5);
    ctx.restore();
    ctx.globalAlpha = 1;
    disque(ctx, 177, 198, 5, CLAIR); disque(ctx, 258, 165, 3.5, CLAIR); disque(ctx, 273, 210, 4.5, CLAIR);
}

function bouclier(ctx, x, y, actif) {
    const forme = (dx, dy, e, couleur) => {
        ctx.fillStyle = couleur; ctx.beginPath();
        ctx.moveTo(x, y - dy); ctx.lineTo(x + dx * e, y - dy + 8); ctx.lineTo(x + dx * e * 0.86, y + 8);
        ctx.lineTo(x, y + dy); ctx.lineTo(x - dx * e * 0.86, y + 8); ctx.lineTo(x - dx * e, y - dy + 8);
        ctx.closePath(); ctx.fill();
    };
    forme(20, 24, 1, actif ? ORANGE : '#0f1322');
    forme(20, 18, 0.7, actif ? '#1d0f0a' : '#141a2b');
    goutte(ctx, x, y - 11, y + 11, actif ? CLAIR : '#0b0e19');
}

// Les trois emplacements : cristal, joker, décor (allumés quand on en possède)
function emplacement(ctx, x, type, actif) {
    rond(ctx, x, 300, 57, 57, 12, '#0f1424');
    trait(ctx, actif ? ORANGE : '#242d45', 1.5, () => ctx.roundRect(x, 300, 57, 57, 12));
    const c = x + 28.5, m = 328.5, couleur = actif ? CLAIR : '#2b344d';
    trait(ctx, couleur, 3, () => {
        if (type === 'cristal') {
            ctx.moveTo(c, m - 13); ctx.lineTo(c + 10, m); ctx.lineTo(c, m + 13); ctx.lineTo(c - 10, m); ctx.closePath();
        } else if (type === 'joker') {
            ctx.moveTo(c, m - 12); ctx.lineTo(c + 12, m - 6); ctx.quadraticCurveTo(c + 10, m + 9, c, m + 14);
            ctx.quadraticCurveTo(c - 10, m + 9, c - 12, m - 6); ctx.closePath();
        } else {
            ctx.roundRect(c - 13, m - 11, 26, 22, 4); ctx.moveTo(c - 9, m + 7); ctx.lineTo(c - 2, m - 1); ctx.lineTo(c + 9, m + 8);
        }
    });
}

function carte(f) {
    // Dessinée en 1200×450 puis réduite à 900 px : image légère, chargée plus vite
    const canvas = createCanvas(900, 338);
    const ctx = canvas.getContext('2d');
    ctx.scale(0.75, 0.75);
    const stade = stadeDe(f), niveau = niveauDe(f.xp);
    const decor = DECORS[f.decor] || { nom: 'Clair', fond: '#070a14' };

    ctx.beginPath(); ctx.roundRect(0, 0, 1200, 450, 32); ctx.clip();
    ctx.fillStyle = decor.fond; ctx.fillRect(0, 0, 1200, 450);
    for (let i = 0; i < 40; i++) {
        disque(ctx, (i * 397 + 61) % 1200, (i * 211 + 17) % 450, 1 + (i % 3) * 0.8, 'rgba(255,255,255,0.28)');
    }
    mascotte(ctx, f, stade);

    // Nom : réduit s'il est trop long
    const nom = f.nom.toUpperCase();
    let taille = 54;
    do { ctx.font = `${taille}px FlammeBlack`; } while (ctx.measureText(nom).width > 660 && --taille > 24);
    texte(ctx, nom, 450, 84, taille, '#fff', 'FlammeBlack');
    texte(ctx, `${stade.nom}${f.voie ? ` · Voie ${C.VOIES[f.voie].nom}` : ''}`.toUpperCase(), 450, 120, 20, CLAIR);

    // Niveau et XP
    const max = niveau >= C.NIVEAU_MAX;
    const debut = xpPour(niveau), fin = xpPour(niveau + 1);
    texte(ctx, `NIV. ${niveau}`, 450, 186, 40, '#fff', 'FlammeBlack');
    ctx.textAlign = 'right';
    texte(ctx, max ? 'NIVEAU MAX' : `${f.xp - debut} / ${fin - debut} XP`, 1110, 186, 22, GRIS);
    ctx.textAlign = 'left';
    rond(ctx, 450, 201, 660, 24, 12, '#1b233b');
    const ratio = max ? 1 : Math.min(1, (f.xp - debut) / (fin - debut));
    if (ratio > 0) {
        const barre = ctx.createLinearGradient(450, 0, 1110, 0);
        barre.addColorStop(0, ORANGE); barre.addColorStop(1, CLAIR);
        rond(ctx, 450, 201, Math.max(24, 660 * ratio), 24, 12, barre);
    }

    // Pièces, série, humeur, décor
    disque(ctx, 468, 264, 12, ORANGE); goutte(ctx, 468, 255, 273, '#ffd08a');
    texte(ctx, f.pieces, 495, 273, 25);
    goutte(ctx, 649, 250, 276, ORANGE);
    texte(ctx, `Série ${f.serie} j`, 669, 273, 25);
    const humeur = humeurDe(f.humeur);
    trait(ctx, GRIS, 2.5, () => ctx.arc(840, 264, 11, 0, Math.PI * 2));
    disque(ctx, 836, 261, 2, GRIS); disque(ctx, 844, 261, 2, GRIS);
    bouche(ctx, 840, 269, 5, humeur.bouche, GRIS, 2);
    texte(ctx, humeur.nom, 867, 273, 25);
    trait(ctx, CLAIR, 2.5, () => ctx.arc(1053, 264, 5, 0, Math.PI * 2));
    for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        trait(ctx, CLAIR, 2.5, () => {
            ctx.moveTo(1053 + Math.cos(a) * 9, 264 + Math.sin(a) * 9);
            ctx.lineTo(1053 + Math.cos(a) * 12, 264 + Math.sin(a) * 12);
        });
    }
    texte(ctx, decor.nom, 1083, 273, 24);

    // Emplacements et ressources
    emplacement(ctx, 450, 'cristal', f.cristaux > 0);
    emplacement(ctx, 519, 'joker', f.jokers > 0);
    emplacement(ctx, 588, 'decor', Boolean(f.decor));
    [['Bûches', f.buches], ['Cristaux', f.cristaux], ['Jokers', f.jokers], ['Duels', f.duelsGagnes || 0]].forEach(([k, v], i) => {
        const x = 690 + i * 108;
        texte(ctx, k.toUpperCase(), x, 317, 14, GRIS);
        texte(ctx, v, x, 350, 30, '#fff', 'FlammeBlack');
    });

    // Badges et quêtes
    const obtenus = badges(f).length;
    for (let i = 0; i < NB_BADGES; i++) bouclier(ctx, 474 + i * 66, 402, i < obtenus);
    const quetes = quetesDuJour(f);
    ctx.textAlign = 'right';
    texte(ctx, `QUÊTES ${quetes.filter(q => q.fait >= q.but).length}/${quetes.length}`, 1110, 411, 22, CLAIR);
    return canvas.toBuffer('image/webp', 82);
}

module.exports = { carte };
