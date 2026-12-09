// Ajoute la route /api/guilds/:id/interserveur au dashboard CoreLab.
// À lancer UNE fois à la racine du bot :  node fix-interserveur.js
// (mets d'abord interserveurDashboard.js dans src/core/)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE = path.join(__dirname, 'src', 'core', 'webDashboard.js');
const NEW = path.join(__dirname, 'src', 'core', 'interserveurDashboard.js');
if (!fs.existsSync(FILE)) { console.error('❌ Introuvable : ' + FILE + '\n   Place ce script à la racine du bot (à côté de index.js).'); process.exit(1); }
if (!fs.existsSync(NEW)) { console.error('❌ Mets d’abord interserveurDashboard.js dans src/core/.'); process.exit(1); }

const s = fs.readFileSync(FILE, 'utf8');
if (s.includes("require('./interserveurDashboard')")) { console.log('✅ Rien à changer : la route est déjà là.'); process.exit(0); }
const ANCRE = '  const botProfileRoute = p.match(';
if (!s.includes(ANCRE)) { console.error('❌ Repère « botProfileRoute » introuvable dans webDashboard.js.'); process.exit(1); }

const ROUTE = `  /* ---------- Interserveur : état, liste du réseau, liaison du salon ---------- */
  const isvRoute = p.match(/^\\/api\\/guilds\\/(\\d+)\\/interserveur$/);
  if (isvRoute) {
    const iGuild = client.guilds.cache.get(isvRoute[1]);
    if (!iGuild) return J(404, { error: 'bot_absent' });
    let iBody = {};
    if (req.method === 'POST') { try { iBody = await readBody(req); } catch { return J(400, { error: 'invalid' }); } }
    try {
      const r = await require('./interserveurDashboard').handle({ client, guild: iGuild, method: req.method, body: iBody, user: sess.user });
      return J(r.code, r.body);
    } catch (e) {
      console.error('[WebDashboard] interserveur :', e.message);
      return J(500, { error: 'interserveur' });
    }
  }
`;
const out = s.replace(ANCRE, ROUTE + ANCRE);
fs.writeFileSync(FILE + '.bak', s);
fs.writeFileSync(FILE, out);
try {
  execFileSync(process.execPath, ['--check', FILE], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', NEW], { stdio: 'pipe' });
} catch (e) {
  fs.writeFileSync(FILE, s);
  console.error('❌ Erreur de syntaxe, fichier d’origine remis :\n' + String(e.stderr || e.message));
  process.exit(1);
}
console.log('✅ Route interserveur ajoutée à webDashboard.js (sauvegarde : webDashboard.js.bak).');
