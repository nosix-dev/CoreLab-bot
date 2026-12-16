'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { getGuildConfig } = require('../core/config');
const F = require('../core/flamme');
const { FLAMME: { GAINS: G } } = require('../core/flammeConstants');

const vocal = new Map();      // guild:user -> début
const etincelles = new Map(); // guild -> dernière apparition

const actif = cfg => cfg.flamme_gains_enabled !== false;
const exclu = (cfg, salon) => (cfg.flamme_excluded_channels || []).map(String).includes(String(salon));
const enVocal = m => m?.voice?.channelId && !m.voice.selfMute && !m.voice.selfDeaf && !m.voice.serverMute && !m.voice.serverDeaf;

function registerFlammeHandler(client) {
    client.on('messageCreate', async message => {
        try {
            if (!message.guild || message.author.bot || message.webhookId) return;
            const cfg = getGuildConfig(message.guild.id);
            if (!actif(cfg) || exclu(cfg, message.channel.id)) return;
            F.gainPassif(message.author.id, message.guild.id, 'message',
                cfg.flamme_message_coins ?? G.messagePieces, cfg.flamme_message_daily_cap ?? G.messagePlafond,
                cfg.flamme_message_cooldown_ms ?? G.messageCooldown);

            // Étincelle sauvage : au plus une par heure et par serveur
            if (!cfg.flamme_sparks_enabled || Math.random() > 0.02) return;
            if (Date.now() - (etincelles.get(message.guild.id) || 0) < 3_600_000) return;
            etincelles.set(message.guild.id, Date.now());
            const msg = await message.channel.send({
                content: '✨ Une étincelle sauvage apparaît !',
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('flammespark').setLabel('Attraper').setStyle(ButtonStyle.Primary))],
            });
            const collecteur = msg.createMessageComponentCollector({ time: 60_000, max: 1 });
            collecteur.on('collect', i => {
                const g = F.etincelle(i.user.id, i.user.username);
                i.update({ content: `✨ ${i.user} l’attrape : +${g.pieces} pièces, +${g.buches} bûches.`, components: [], allowedMentions: { parse: [] } }).catch(() => {});
            });
            collecteur.on('end', c => { if (!c.size) msg.delete().catch(() => {}); });
        } catch (error) {
            console.error('[Flamme] message :', error.message);
        }
    });

    client.on('interactionCreate', async interaction => {
        if (!interaction.isButton() || !interaction.customId.startsWith('flamme:')) return;
        try {
            await require('../commands/flamme').bouton(interaction);
        } catch (error) {
            console.error('[Flamme] bouton :', error.message);
            if (!interaction.replied && !interaction.deferred) interaction.reply({ content: '❌ Erreur.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    });

    // Vocal : on vérifie toutes les 30 s qui est présent et non muet
    const timer = setInterval(() => {
        try {
            const presents = new Set();
            for (const guild of client.guilds.cache.values()) {
                const cfg = getGuildConfig(guild.id);
                if (!actif(cfg)) continue;
                for (const etat of guild.voiceStates.cache.values()) {
                    const m = etat.member;
                    if (!m || m.user.bot || !enVocal(m) || exclu(cfg, etat.channelId) || !F.get(m.id)) continue;
                    const cle = `${guild.id}:${m.id}`;
                    presents.add(cle);
                    if (!vocal.has(cle)) vocal.set(cle, Date.now());
                    if (Date.now() - vocal.get(cle) < (cfg.flamme_voice_interval_ms ?? G.vocalIntervalle)) continue;
                    vocal.set(cle, Date.now());
                    F.gainPassif(m.id, guild.id, 'vocal', cfg.flamme_voice_coins ?? G.vocalPieces, cfg.flamme_voice_daily_cap ?? G.vocalPlafond);
                }
            }
            for (const cle of vocal.keys()) if (!presents.has(cle)) vocal.delete(cle);
        } catch (error) {
            console.error('[Flamme] vocal :', error.message);
        }
    }, 30_000);
    timer.unref?.();
    console.log('✅ Module Flamme initialisé.');
}

module.exports = { registerFlammeHandler };
