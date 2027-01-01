'use strict';
// Bannière d'annonce : fond blanc CoreLab + pastille « Mise à jour X.Y.Z ».
const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, Image } = require('@napi-rs/canvas');

const FOND = path.join(__dirname, '../../assets/banniere_version.png');
GlobalFonts.registerFromPath(path.join(__dirname, '../assets/fonts-banniere/Poppins-Bold.ttf'), 'CoreLabBanniere');

function banniereVersion(version) {
  const img = new Image();
  img.src = fs.readFileSync(FOND);
  if (!img.width) throw new Error('fond de bannière non décodé');
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const v = String(version || '').trim().replace(/^v/i, '');
  if (v) {
    const texte = 'Mise à jour ' + v;
    ctx.font = '50px "CoreLabBanniere"';
    const w = ctx.measureText(texte).width + 90, h = 86;
    const x = (img.width - w) / 2, y = 512;
    ctx.fillStyle = '#E8510D';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(texte, img.width / 2, y + h / 2 + 3);
  }
  return canvas.toBuffer('image/png');
}

module.exports = { banniereVersion };
