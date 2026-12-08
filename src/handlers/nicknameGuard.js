// ────────────────────────────────────────────────
// nicknameGuard.js — Contrôle Premium des changements de pseudo du bot
// Les changements directs ne sont conservés que si leur auteur, identifié par
// le journal d'audit, possède l'abonnement Personnalisation ou Total.
// ────────────────────────────────────────────────

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig, persist } = require('../core/config');
const auditWarningGuilds = new Set();

function warnAuditPermission(guild) {
    if (auditWarningGuilds.has(guild.id)) return;
    auditWarningGuilds.add(guild.id);
    console.warn(`[NicknameGuard] ${guild.name} : permission « Voir les logs du serveur » requise pour autoriser les changements directs réservés aux abonnés.`);
}

async function trouverAuteurDuChangement(guild, nickname) {
    await new Promise(resolve => setTimeout(resolve, 800));
    if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
        warnAuditPermission(guild);
        return null;
    }

    try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberUpdate, limit: 10 });
        const entry = logs.entries.find(item =>
            String(item.targetId) === String(guild.members.me.id) &&
            Math.abs(Date.now() - item.createdTimestamp) < 15000 &&
            item.changes?.some(change => change.key === 'nick' && (change.new ?? null) === (nickname || null))
        );
        return entry?.executor || null;
    } catch (e) {
        console.error(`[NicknameGuard] Impossible de vérifier l’auteur du changement de pseudo sur ${guild.name} :`, e.message);
        return null;
    }
}

// Corrige le pseudo du bot sur un serveur s'il ne correspond pas à la valeur attendue.
async function corrigerPseudoSurGuilde(guild) {
    try {
        const me = guild.members.me;
        if (!me) return;
        const cfg = getGuildConfig(guild.id);
        const pseudoAttendu = cfg.bot_nickname || null;
        if ((me.nickname || null) === pseudoAttendu) return;
        await me.setNickname(pseudoAttendu, 'Restauration automatique du pseudo par défaut du bot');
    } catch (e) {
        console.error(`Erreur correction pseudo au démarrage (guilde ${guild.id}) :`, e.message);
    }
}

// À appeler une fois au démarrage (event 'ready') pour rattraper les serveurs où
// le pseudo du bot a déjà été changé avant l'installation de ce système.
async function synchroniserPseudosAuDemarrage(client) {
    for (const guild of client.guilds.cache.values()) {
        await corrigerPseudoSurGuilde(guild);
        // Petite pause pour éviter de déclencher un rate limit Discord si le bot
        // est présent sur beaucoup de serveurs.
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    console.log('✅  Pseudos du bot synchronisés sur tous les serveurs.');
}

function registerNicknameGuardHandler(client) {
    client.on('guildMemberUpdate', async (oldMember, newMember) => {
        try {
            // On ne s'intéresse qu'aux changements sur le bot lui-même
            if (newMember.id !== newMember.guild.members.me?.id) return;
            if (oldMember.nickname === newMember.nickname) return;

            let cfg = getGuildConfig(newMember.guild.id);
            let pseudoAttendu = cfg.bot_nickname || null;

            // Le changement correspond déjà à ce qui est attendu (ex: notre propre
            // /set-nickname ou /reset-nickname vient de s'appliquer) → rien à faire.
            if ((newMember.nickname || null) === pseudoAttendu) return;

            const auteur = await trouverAuteurDuChangement(newMember.guild, newMember.nickname);
            let estAbonne = false;
            if (auteur) {
                try { estAbonne = require('../core/premium').estPremiumCustomisation(auteur.id); }
                catch (e) { console.error('[NicknameGuard] Vérification Premium impossible :', e.message); }
            }
            if (auteur && estAbonne) {
                const ancienPseudo = cfg.bot_nickname, ancienProfil = cfg.bot_profile;
                cfg.bot_nickname = newMember.nickname || null;
                cfg.bot_profile = { ...cfg.bot_profile, nickname: newMember.nickname || '', font: 'normal' };
                try {
                    await persist('configuration');
                    console.log(`[NicknameGuard] Changement direct du pseudo autorisé pour l’abonné ${auteur.id} sur ${newMember.guild.name}.`);
                    return;
                } catch (e) {
                    cfg.bot_nickname = ancienPseudo;
                    cfg.bot_profile = ancienProfil;
                    console.error(`[NicknameGuard] Impossible d’enregistrer le pseudo autorisé sur ${newMember.guild.name} :`, e.message);
                }
            } else if (auteur) {
                console.log(`[NicknameGuard] Changement direct refusé pour ${auteur.id} sur ${newMember.guild.name} : abonnement Personnalisation ou Total requis.`);
            }

            cfg = getGuildConfig(newMember.guild.id);
            pseudoAttendu = cfg.bot_nickname || null;
            if ((newMember.nickname || null) === pseudoAttendu) return;
            await newMember.setNickname(pseudoAttendu, 'Changement direct réservé aux abonnés Personnalisation ou Total');
        } catch (e) {
            console.error('Erreur handler nicknameGuard (guildMemberUpdate) :', e);
        }
    });

    console.log('✅ Système de protection du pseudo du bot initialisé.');
}

module.exports = { registerNicknameGuardHandler, synchroniserPseudosAuDemarrage };