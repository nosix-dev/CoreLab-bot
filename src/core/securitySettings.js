// src/core/securitySettings.js : réglages de la page « CoreLab Security » du dashboard
// (onglets Anti-Nuke et Verrouillage). Stockés dans bot_config.json : security_antinuke, security_lockdown.
// L'interrupteur Anti-Nuke est recopié dans anti_nuke_enabled pour que /protect et le dashboard restent alignés.

const RULES = {
  channel_delete: { enabled: true, limit: 3, window: 60 },
  channel_create: { enabled: false, limit: 5, window: 60 },
  role_delete: { enabled: true, limit: 3, window: 60 },
  member_ban: { enabled: true, limit: 4, window: 60 },
  member_kick: { enabled: true, limit: 4, window: 60 },
  webhook_create: { enabled: false, limit: 3, window: 60 },
  bot_add: { enabled: true, limit: 1, window: 300 },
  perm_grant: { enabled: true, limit: 1, window: 60 }
};
const PUNISH = ['alert', 'strip', 'kick', 'ban'];
const SCOPES = ['all', 'channels'];
const AUTO_UNLOCK = [0, 15, 30, 60, 180, 720];
const DEF_MSG = '🔒 Le serveur est temporairement verrouillé par l’équipe de modération. Merci de patienter.';

const idList = (a, max = 50) => Array.isArray(a) ? [...new Set(a.map(String))].filter(x => /^\d{5,25}$/.test(x)).slice(0, max) : [];
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/* ---------- Lecture ---------- */
function readAnti(cfg) {
  const s = cfg.security_antinuke && typeof cfg.security_antinuke === 'object' ? cfg.security_antinuke : {};
  const rules = {};
  for (const [k, d] of Object.entries(RULES)) {
    const r = (s.rules && s.rules[k]) || {};
    rules[k] = { enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled, limit: clampInt(r.limit, 1, 50, d.limit), window: clampInt(r.window, 5, 3600, d.window) };
  }
  return { enabled: !!cfg.anti_nuke_enabled, punishment: PUNISH.includes(s.punishment) ? s.punishment : 'alert', trusted_roles: idList(s.trusted_roles), rules };
}
function readLock(cfg) {
  const s = cfg.security_lockdown && typeof cfg.security_lockdown === 'object' ? cfg.security_lockdown : {};
  return {
    scope: SCOPES.includes(s.scope) ? s.scope : 'all',
    channels: idList(s.channels, 100),
    exclude_roles: idList(s.exclude_roles),
    auto_unlock_min: AUTO_UNLOCK.includes(Number(s.auto_unlock_min)) ? Number(s.auto_unlock_min) : 0,
    auto_on_raid: s.auto_on_raid === true,
    message: typeof s.message === 'string' && s.message.trim() ? s.message.slice(0, 1000) : DEF_MSG
  };
}
const READERS = { secanti: readAnti, seclock: readLock };
function read(type, cfg) { return READERS[type](cfg || {}); }

/* ---------- Validation (PUT) ---------- */
function check(type, v, cur, ctx) {
  const bad = reason => ({ err: reason });
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('format invalide');
  const known = JSON.stringify(cur || {});
  const roleOk = id => ctx.guild.roles.cache.has(id) || known.includes(id);
  const chanOk = id => ctx.chanIds.has(id) || known.includes(id);
  if (type === 'secanti') {
    const trusted_roles = idList(v.trusted_roles);
    if (!trusted_roles.every(roleOk)) return bad('rôle de confiance introuvable');
    const rules = {};
    for (const [k, d] of Object.entries(RULES)) {
      const r = (v.rules && v.rules[k]) || {};
      rules[k] = { enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled, limit: clampInt(r.limit, 1, 50, d.limit), window: clampInt(r.window, 5, 3600, d.window) };
    }
    return { value: { enabled: v.enabled === true, punishment: PUNISH.includes(v.punishment) ? v.punishment : 'alert', trusted_roles, rules } };
  }
  if (type === 'seclock') {
    const channels = idList(v.channels, 100), exclude_roles = idList(v.exclude_roles);
    if (!channels.every(chanOk)) return bad('salon introuvable');
    if (!exclude_roles.every(roleOk)) return bad('rôle exclu introuvable');
    const msg = String(v.message || '').trim().slice(0, 1000);
    return { value: {
      scope: SCOPES.includes(v.scope) ? v.scope : 'all', channels, exclude_roles,
      auto_unlock_min: AUTO_UNLOCK.includes(Number(v.auto_unlock_min)) ? Number(v.auto_unlock_min) : 0,
      auto_on_raid: v.auto_on_raid === true, message: msg || DEF_MSG
    } };
  }
  return bad('type inconnu');
}

/* Après une écriture : l'interrupteur Anti-Nuke pilote le réglage historique du bot */
function syncFlags(cfg) {
  if (cfg.security_antinuke && typeof cfg.security_antinuke.enabled === 'boolean') cfg.anti_nuke_enabled = cfg.security_antinuke.enabled;
}

module.exports = { RULES, read, check, syncFlags };
