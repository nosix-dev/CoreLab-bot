// node test-welcomeCard.js  →  écrit welcome-test.png (même réglages que le modèle « Classique » du dashboard)
const fs = require('fs');
const { renderWelcomeCard } = require('./welcomeCard');
const T = (o) => Object.assign({ t: 'text', x: 0, y: 0, w: 300, h: 40, o: 100, vis: true, text: 'Texte', font: 'Montserrat', weight: 700, size: 24, color: '#ffffff', align: 'left', upper: false, shadow: false, stroke: 0, strokeColor: '#000000' }, o);
const model = { v: 1, enabled: true, bg: ['#1b1d22', '#2f343d'], layers: [
  T({ text: 'Tu es notre {memberCount.ordinal} membre', x: 330, y: 222, w: 640, h: 36, size: 22, weight: 600, color: '#dbdee1' }),
  T({ text: '{server}', x: 330, y: 146, w: 640, h: 72, size: 56, weight: 900, shadow: true }),
  { t: 'shape', name: 'Barre', x: 300, y: 150, w: 8, h: 106, o: 100, vis: true, kind: 'rect', fill: '#e8510d', radius: 0 },
  T({ text: 'BIENVENUE SUR', x: 330, y: 108, w: 640, h: 28, size: 18, weight: 700, color: '#b5bac1', upper: true }),
  { t: 'avatar', x: 70, y: 112, w: 160, h: 160, o: 100, vis: true, shape: 'circle', border: 6, borderColor: '#e8510d' }
] };
renderWelcomeCard(model, {
  server: '🪖 La Légion', user: 'Azrak', memberCount: 128,
  avatar: 'https://cdn.discordapp.com/embed/avatars/0.png'
}).then((png) => { fs.writeFileSync('welcome-test.png', png); console.log('welcome-test.png écrit (' + png.length + ' octets)'); })
  .catch((e) => { console.error(e); process.exit(1); });
