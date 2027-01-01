// Résultat de /poke-wheel : image en thème clair (roue arrêtée + carte + infos)
const path = require('path');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');

const dir = path.join(__dirname, '..', 'assets', 'wheel', 'fonts-banniere');
let fonts = [];
try { fonts = require('fs').readdirSync(dir).filter(f => /\.(ttf|otf)$/i.test(f)); } catch { }
const bold = fonts.find(f => /bold/i.test(f)) || fonts[0];
if (bold) GlobalFonts.registerFromPath(path.join(dir, bold), 'ResultBold');
const font = n => `bold ${n}px ResultBold, "DejaVu Sans", sans-serif`;

const ORANGE = '#E8510D', INK = '#1B1D23', MUTED = '#5B606D';
// [id, couleur, début, fin] en degrés, 0 = en haut
const SECTORS = [
  ['commun', '#9EA5B6', -65, 65], ['peu_commun', '#2EBE69', 65, 150], ['rare', '#4F63F0', 150, 210],
  ['mythique', '#2C2C38', 210, 233], ['legendaire', '#F5B628', 233, 256], ['epique', '#EB4248', 256, 295],
];
const rad = d => (d - 90) * Math.PI / 180;

function box(ctx, x, y, w, h, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
}
function text(ctx, value, x, y, size, color, max) {
  ctx.fillStyle = color;
  do { ctx.font = font(size); size--; } while (max && size > 12 && ctx.measureText(value).width > max);
  ctx.fillText(value, x, y);
}
function disc(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}

// La roue est tournée pour que la rareté obtenue soit sous la flèche
function drawWheel(ctx, cx, cy, R, rarityId) {
  const won = SECTORS.find(s => s[0] === rarityId) || SECTORS[0];
  const turn = -(won[2] + won[3]) / 2;
  disc(ctx, cx, cy, R + 26, ORANGE);
  disc(ctx, cx, cy, R + 18, '#FFFFFF');
  for (const [, color, a, b] of SECTORS) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, rad(a + turn), rad(b + turn)); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 4; ctx.stroke();
  }
  for (let i = 0; i < 24; i++) {
    disc(ctx, cx + (R + 9) * Math.cos(rad(i * 15)), cy + (R + 9) * Math.sin(rad(i * 15)), 5, ORANGE);
  }
  disc(ctx, cx, cy, 48, '#FFFFFF');
  disc(ctx, cx, cy, 38, ORANGE);
  ctx.fillStyle = ORANGE; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 7;
  ctx.beginPath(); ctx.moveTo(cx - 30, cy - R - 38); ctx.lineTo(cx + 30, cy - R - 38); ctx.lineTo(cx, cy - R + 22);
  ctx.closePath(); ctx.stroke(); ctx.fill();
}

async function fetchImage(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return res.ok ? await loadImage(Buffer.from(await res.arrayBuffer())) : null;
  } catch { return null; }
}

// tiles : [[libellé, valeur], ...] (texte sans emoji)
async function wheelResultImage({ title, name, badge, rarityId, cardUrl, tiles }) {
  const canvas = createCanvas(1400, 1100);
  const ctx = canvas.getContext('2d');
  box(ctx, 0, 0, 1400, 1100, 32, '#CFD3DC');
  text(ctx, title, 60, 100, 56, INK, 880);
  text(ctx, name, 60, 180, 48, ORANGE, 880);
  if (badge) {
    box(ctx, 980, 58, 360, 66, 33, ORANGE);
    ctx.textAlign = 'center';
    text(ctx, badge, 1160, 101, 28, '#FFFFFF', 320);
    ctx.textAlign = 'left';
  }

  const card = cardUrl ? await fetchImage(cardUrl) : null;
  box(ctx, 60, 230, card ? 740 : 1280, 700, 28, '#E4E7EE');
  drawWheel(ctx, card ? 430 : 700, 600, 290, rarityId);
  if (card) {
    box(ctx, 830, 230, 510, 700, 28, '#E4E7EE');
    const scale = Math.min(470 / card.width, 660 / card.height);
    const w = card.width * scale, h = card.height * scale;
    ctx.drawImage(card, 1085 - w / 2, 580 - h / 2, w, h);
  }

  const width = (1280 - 20 * (tiles.length - 1)) / tiles.length;
  tiles.forEach(([label, value], i) => {
    const x = 60 + i * (width + 20);
    box(ctx, x, 956, width, 108, 20, '#F4F5F8');
    text(ctx, label, x + 22, 995, 22, MUTED, width - 44);
    text(ctx, value, x + 22, 1040, 30, INK, width - 44);
  });
  return canvas.encode('png');
}

module.exports = { wheelResultImage };
