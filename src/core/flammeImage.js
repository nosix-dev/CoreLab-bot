'use strict';

const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { FLAMME: C } = require('./flammeConstants');
const { niveauDe, stadeDe, xpPour } = require('./flamme');

for (const [fichier, nom] of [['Inter-Bold.otf', 'FlammeBold'], ['Inter-Regular.otf', 'FlammeText']]) {
    GlobalFonts.registerFromPath(path.join(__dirname, '..', 'assets', fichier), nom);
}

const DECORS = { nuit: ['#0d1030', '#232a63'], foret: ['#0e241a', '#1f4a32'], aurore: ['#10263a', '#3d2a5c'] };

function forme(ctx, x, base, h, couleur) {
    const w = h * 0.36;
    ctx.fillStyle = couleur;
    ctx.beginPath();
    ctx.moveTo(x, base);
    ctx.bezierCurveTo(x - w * 1.5, base - h * 0.05, x - w, base - h * 0.55, x - w * 0.1, base - h);
    ctx.bezierCurveTo(x, base - h * 0.62, x + w * 0.45, base - h * 0.66, x + w * 0.55, base - h * 0.76);
    ctx.bezierCurveTo(x + w * 1.35, base - h * 0.35, x + w * 1.2, base - h * 0.05, x, base);
    ctx.fill();
}

function carte(f) {
    const canvas = createCanvas(900, 380);
    const ctx = canvas.getContext('2d');
    const stade = stadeDe(f), niveau = niveauDe(f.xp);
    const fond = ctx.createLinearGradient(0, 0, 900, 380);
    const [a, b] = DECORS[f.decor] || ['#1e1f22', '#2b2d31'];
    fond.addColorStop(0, a); fond.addColorStop(1, b);
    ctx.fillStyle = fond; ctx.fillRect(0, 0, 900, 380);

    // Flamme : grandit avec le stade, pâlit quand l'humeur est basse
    const h = 120 + stade.num * 34;
    const bord = f.voie ? C.VOIES[f.voie].couleur : '#e8510d';
    const lueur = ctx.createRadialGradient(170, 230, 10, 170, 230, 170);
    lueur.addColorStop(0, `${bord}66`); lueur.addColorStop(1, `${bord}00`);
    ctx.fillStyle = lueur; ctx.fillRect(0, 0, 360, 380);
    ctx.globalAlpha = f.humeur < 25 ? 0.55 : 1;
    forme(ctx, 170, 335, h, bord);
    forme(ctx, 174, 330, h * 0.68, '#ff9b21');
    forme(ctx, 170, 324, h * 0.40, '#ffe27a');
    ctx.globalAlpha = 1;

    const texte = (t, x, y, taille, couleur = '#fff', police = 'FlammeBold') => {
        ctx.font = `${taille}px ${police}`; ctx.fillStyle = couleur; ctx.fillText(t, x, y);
    };
    texte(f.nom, 360, 80, 44);
    texte(`${stade.nom} · ${f.temperament}${f.voie ? ` · Voie ${C.VOIES[f.voie].nom}` : ''}`, 360, 118, 22, '#b5bac1', 'FlammeText');
    texte(`Niveau ${niveau}`, 360, 178, 34, '#ff9b21');

    const debut = xpPour(niveau), fin = xpPour(niveau + 1);
    const ratio = niveau >= C.NIVEAU_MAX ? 1 : (f.xp - debut) / (fin - debut);
    ctx.fillStyle = '#111214'; ctx.fillRect(360, 196, 490, 18);
    ctx.fillStyle = '#e8510d'; ctx.fillRect(360, 196, 490 * ratio, 18);
    texte(niveau >= C.NIVEAU_MAX ? 'Niveau maximum' : `${f.xp - debut} / ${fin - debut} XP`, 360, 238, 18, '#b5bac1', 'FlammeText');

    [['Humeur', `${f.humeur}/100`], ['Série', `${f.serie} j`], ['Pièces', f.pieces], ['Bûches', f.buches]].forEach(([k, v], i) => {
        const x = 360 + i * 130;
        texte(k, x, 290, 18, '#b5bac1', 'FlammeText');
        texte(String(v), x, 325, 28);
    });
    return canvas.toBuffer('image/png');
}

module.exports = { carte };
