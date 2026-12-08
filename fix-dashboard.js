// Correctif du dashboard CoreLab : à lancer UNE fois à la racine du bot avec  node fix-dashboard.js
// 1) remet la fonction economyApi()  2) corrige la lecture de l'interserveur  3) erreurs 500 lisibles (CORS + pile)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE = path.join(__dirname, 'src', 'core', 'webDashboard.js');
if (!fs.existsSync(FILE)) { console.error('❌ Introuvable : ' + FILE + '\n   Place ce script à la racine du bot (à côté de index.js).'); process.exit(1); }
let s = fs.readFileSync(FILE, 'utf8');
const avant = s;
const fait = [];

// 1) economyApi manquante
if (!/function economyApi\s*\(/.test(s)) {
  const ancre = /function interserveurApi\(\)[^\n]*\n/;
  const ligne = "function economyApi() { try { return require('../commands/economy').dashboard || null; } catch { return null; } }\n";
  if (ancre.test(s)) s = s.replace(ancre, m => m + ligne);
  else s = s.replace(/function rankupApi\(\)[^\n]*\n/, m => m + ligne);
  if (!/function economyApi\s*\(/.test(s)) { console.error('❌ Impossible de placer economyApi()'); process.exit(1); }
  fait.push('economyApi() ajoutée');
}

// 2) Interserveur : api.view(client, …) n'existe pas -> cfgOf(guildId, false)
const bloc = /if \(mod\.store === 'interserveur'\) \{\s*const api = interserveurApi\(\);\s*if \(!api\) return \{[^}]*\};\s*const v = api\.view\(client, guildId\);\s*return \{[^}]*\};\s*\}/;
if (bloc.test(s)) {
  s = s.replace(bloc, `if (mod.store === 'interserveur') {
    const api = interserveurApi();
    const v = api ? api.cfgOf(guildId, false) : null;
    return { enabled: v ? v.enabled !== false : true, channelId: v?.channelId || null, blocked: v?.blocked || [] };
  }`);
  fait.push('lecture de l’interserveur corrigée');
} else if (/api\.view\(client/.test(s)) {
  console.error('❌ Le bloc interserveur a une forme inattendue : corrige-le à la main (voir le message de Claude).'); process.exit(1);
}

// 3) Erreurs 500 avec en-têtes CORS et pile complète dans les logs
const handle = /route\(req, res, ctx, url\)\.catch\(e => \{\s*console\.error\('\[WebDashboard\] :', e\.message\);\s*if \(!res\.headersSent\) \{ res\.writeHead\(500, \{ 'Content-Type': 'application\/json' \}\); res\.end\('\{"error":"server"\}'\); \}\s*\}\);/;
if (handle.test(s)) {
  s = s.replace(handle, `route(req, res, ctx, url).catch(e => {
    console.error('[WebDashboard]', req.method, url.pathname, ':', (e && e.stack) || e);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Vary': 'Origin' });
      res.end(JSON.stringify({ error: 'server', detail: String((e && e.message) || e).slice(0, 200) }));
    }
  });`);
  fait.push('erreurs 500 lisibles par le site');
}

if (s === avant) { console.log('✅ Rien à changer : le fichier est déjà corrigé.'); process.exit(0); }

fs.writeFileSync(FILE + '.bak', avant);
fs.writeFileSync(FILE, s);
try { execFileSync(process.execPath, ['--check', FILE], { stdio: 'pipe' }); }
catch (e) {
  fs.writeFileSync(FILE, avant);
  console.error('❌ Erreur de syntaxe après correction, fichier d’origine remis :\n' + String(e.stderr || e.message));
  process.exit(1);
}
console.log('✅ webDashboard.js corrigé : ' + fait.join(', ') + '.\n   Sauvegarde : src/core/webDashboard.js.bak');
