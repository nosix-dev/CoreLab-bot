'use strict';

const { getGuildConfig } = require('../core/config');
const { getDiamant, addMessageGems, addVoiceGems } = require('../core/diamant');
const { DIAMANT_CONSTANTES: C } = require('../core/diamantConstants');

const voiceSessions = new Map();

function gainsEnabled(guildId) {
    const cfg = getGuildConfig(guildId);
    return cfg.diamant_gains_enabled !== false;
}

function channelExcluded(guildId, channelId) {
    const cfg = getGuildConfig(guildId);
    return (cfg.diamant_excluded_channels || []).map(String).includes(String(channelId));
}

function gainOptions(guildId, type) {
    const cfg = getGuildConfig(guildId);
    if (type === 'message') return {
        amount: cfg.diamant_message_gems ?? C.GAINS.MESSAGE_GEMMES,
        cooldownMs: cfg.diamant_message_cooldown_ms ?? C.GAINS.MESSAGE_COOLDOWN_MS,
        dailyCap: cfg.diamant_message_daily_cap ?? C.GAINS.MESSAGE_PLAFOND_JOUR,
    };
    return {
        amount: cfg.diamant_voice_gems ?? C.GAINS.VOCAL_GEMMES,
        intervalMs: cfg.diamant_voice_interval_ms ?? C.GAINS.VOCAL_INTERVALLE_MS,
        dailyCap: cfg.diamant_voice_daily_cap ?? C.GAINS.VOCAL_PLAFOND_JOUR,
    };
}

function registerDiamantHandler(client) {
    client.on('messageCreate', async message => {
        try {
            if (!message.guild || message.author.bot || message.webhookId) return;
            if (!gainsEnabled(message.guild.id)) return;
            if (channelExcluded(message.guild.id, message.channel.id)) return;
            if (!getDiamant(message.author.id)) return;
            addMessageGems(message.author.id, message.guild.id, message.channel.id, gainOptions(message.guild.id, 'message'));
        } catch (error) {
            console.error('[Diamant] gain message :', error.message);
        }
    });

    client.on('voiceStateUpdate', (before, after) => {
        try {
            if (!after.guild || after.member?.user?.bot) return;
            const key = `${after.guild.id}:${after.member.id}`;
            const joined = !!after.channelId;
            const muted = after.selfMute || after.selfDeaf || after.serverMute || after.serverDeaf;
            if (!joined || muted || !gainsEnabled(after.guild.id) || channelExcluded(after.guild.id, after.channelId)) {
                voiceSessions.delete(key);
                return;
            }
            const current = voiceSessions.get(key);
            if (!current || current.channelId !== after.channelId) voiceSessions.set(key, { channelId: after.channelId, startedAt: Date.now() });
        } catch (error) {
            console.error('[Diamant] état vocal :', error.message);
        }
    });

    const timer = setInterval(() => {
        const now = Date.now();
        for (const [key, session] of voiceSessions.entries()) {
            const [guildId, userId] = key.split(':');
            const guild = client.guilds.cache.get(guildId);
            const member = guild?.members.cache.get(userId);
            if (!member || !member.voice.channelId || member.voice.selfMute || member.voice.selfDeaf || member.voice.serverMute || member.voice.serverDeaf) {
                voiceSessions.delete(key);
                continue;
            }
            if (session.channelId !== member.voice.channelId) {
                voiceSessions.set(key, { channelId: member.voice.channelId, startedAt: now });
                continue;
            }
            if (channelExcluded(guildId, member.voice.channelId) || !gainsEnabled(guildId)) continue;
            if (!getDiamant(userId)) continue;
            const options = gainOptions(guildId, 'voice');
            if (now - session.startedAt < Math.max(60000, Number(options.intervalMs) || C.GAINS.VOCAL_INTERVALLE_MS)) continue;
            addVoiceGems(userId, guildId, options);
            session.startedAt = now;
        }
    }, 15000);
    timer.unref?.();

    console.log('✅ Module Diamant initialisé.');
}

module.exports = { registerDiamantHandler };
