'use strict';

// ─────────────────────────────────────────────────────────────────────────
// Éditeur de la carte de bienvenue / au revoir par défaut (image générée par le bot).
// Ouvert depuis le bouton « 🎨 Carte » du panneau /settings → Premium.
//
// Carte « pro » minimaliste : titre + avatar à droite, logo CoreLab en filigrane.
// Modifiable : titre, couleurs (accent, fond, titre, contour d'avatar), avatar (forme, contour, masqué),
// filigrane (affiché / visibilité), image de fond (assombrissement).
// Les réglages sont stockés dans cfg.welcome_card / cfg.goodbye_card.
// Rendu : renderWelcomeCard() dans core/welcomeCard.js.
// ─────────────────────────────────────────────────────────────────────────

const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  LabelBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  AttachmentBuilder,
  MessageFlags
} = require('discord.js');
const { getGuildConfig } = require('./config');
const { persist } = require('./data');
const { renderWelcomeCard, findCardBackground, CARD_BG_DIR, CARD_BG_EXTS } = require('./welcomeCard');

const MAX_BG_SIZE = 8 * 1024 * 1024; // 8 Mo
const PANEL_TIMEOUT_MS = 10 * 60 * 1000;
const { buildColorLabel, lireCouleurChamp, colorToHex } = require('./colorPalette');
const HEX_RE = /^#?([0-9a-f]{6})$/i;

function keyFor(kind) { return kind === 'goodbye' ? 'goodbye_card' : 'welcome_card'; }

function getCard(guildId, kind) {
  const card = getGuildConfig(guildId)[keyFor(kind)] || {};
  // anciens serveurs : l'opacité du panneau était enregistrée sous un autre nom
  const old = 'glassOpacity';
  if (card[old] !== undefined && card.panelOpacity === undefined) return { ...card, panelOpacity: card[old] };
  return card;
}

function patchCard(guildId, kind, patch) {
  const cfg = getGuildConfig(guildId);
  const key = keyFor(kind);
  const next = { ...(cfg[key] || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;          // champ non touché
    if (v === null || v === '') delete next[k]; // valeur vide = retour au défaut
    else next[k] = v;
  }
  if (Object.keys(next).length) cfg[key] = next; else delete cfg[key];
  persist('config');
}

function removeBackground(guildId, kind) {
  for (const ext of CARD_BG_EXTS) {
    const p = path.join(CARD_BG_DIR, `${guildId}_${kind}.${ext}`);
    if (fs.existsSync(p)) { try { fs.unlinkSync(p); } catch { /* ignoré */ } }
  }
}

function summary(guildId, kind) {
  const c = getCard(guildId, kind);
  const bg = findCardBackground(guildId, kind);
  const val = (v, d = 'défaut') => (v === undefined || v === '' ? d : (v === '-' ? 'masqué' : `\`${v}\``));
  const pick = (v, map, d) => (v === undefined ? d : (map[v] || d));
  const pct = (v) => (v === undefined ? 'défaut' : `\`${v}%\``);
  return [
    `🎨 **Carte de ${kind === 'goodbye' ? 'au revoir' : 'bienvenue'}** (image par défaut)`,
    '',
    `**Titre** — ${val(c.title, kind === 'goodbye' ? 'AU REVOIR' : 'BIENVENUE')}`,
    `**Couleurs** — accent : ${val(c.accent, 'orange')} · fond : ${val(c.bg)} · titre : ${val(c.titleColor, 'blanc')} · contour avatar : ${val(c.ringColor, 'accent')}`,
    `**Avatar** — ${c.hideAvatar ? 'masqué' : `${pick(c.avatarShape, { arrondi: 'carré arrondi', carre: 'carré' }, 'rond')} · contour ${c.avatarRing === false ? 'masqué' : 'affiché'}`}`,
    `**Logo en filigrane** — ${c.watermark === false ? 'masqué' : `affiché · visibilité : ${c.watermarkOpacity === undefined ? 'défaut (10)' : `\`${c.watermarkOpacity}\``}`}`,
    `**Fond** — image : ${bg ? `✅ (${bg.ext})` : 'aucune'} · assombrissement : ${pct(c.bgDim)}`,
    '👁️ L\'aperçu ci-dessous se met à jour automatiquement après chaque modification.',
    '',
    'Variables dans le titre : `{user.name}` `{server.name}` `{server.member_count}`',
    'Un champ laissé vide = valeur par défaut. Mets `-` pour masquer le titre.',
    'ℹ️ Si une image personnalisée complète est définie avec le bouton « Image », elle remplace cette carte.'
  ].join('\n');
}

function panelRows(kind) {
  const p = `wcard_${kind}_`;
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${p}text`).setLabel('✏️ Titre').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${p}colors`).setLabel('🎨 Couleurs').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${p}avatar`).setLabel('🧑 Avatar').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${p}wm`).setLabel('🔸 Logo en filigrane').setStyle(ButtonStyle.Primary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${p}bg`).setLabel('🖼️ Image de fond').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${p}bgset`).setLabel('🌫️ Assombrissement').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${p}bgdel`).setLabel('Retirer le fond').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`${p}reset`).setLabel('♻️ Tout réinitialiser').setStyle(ButtonStyle.Danger)
    )
  ];
}

function textInput(id, label, value, { style = TextInputStyle.Short, max = 100, placeholder, desc } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(false).setMaxLength(max);
  if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
  if (value) input.setValue(String(value).slice(0, max));
  const l = new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
  if (desc) l.setDescription(desc.slice(0, 100));
  return l;
}

function selectLabel(id, label, options, current, desc) {
  const select = new StringSelectMenuBuilder().setCustomId(id).setRequired(false).setMinValues(0).setMaxValues(1)
    .addOptions(options.map(o => new StringSelectMenuOptionBuilder().setLabel(o.label).setValue(o.value).setDefault(o.value === current)));
  const l = new LabelBuilder().setLabel(label).setStringSelectMenuComponent(select);
  if (desc) l.setDescription(desc.slice(0, 100));
  return l;
}

function readText(fields, id) {
  try { return fields.getTextInputValue(id).trim(); } catch { return ''; }
}

// Hex : '' → undefined (inchangé) · 'auto' ou '-' → null (défaut) · invalide → false
function readHex(fields, id) {
  const raw = readText(fields, id);
  if (!raw) return undefined;
  if (raw === '-' || /^(auto|défaut|defaut|reset)$/i.test(raw)) return null;
  const m = raw.match(HEX_RE);
  return m ? `#${m[1].toLowerCase()}` : false;
}

// Nombre : '' → undefined (inchangé) · '-' / 'auto' → null (défaut) · invalide → false · sinon borné à [min, max]
function readNum(fields, id, min, max) {
  const raw = readText(fields, id).replace(',', '.').replace('%', '').trim();
  if (!raw) return undefined;
  if (raw === '-' || /^(auto|défaut|defaut|reset)$/i.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return false;
  return Math.max(min, Math.min(max, Math.round(n)));
}

// Select : renvoie la valeur choisie, ou undefined si rien n'a été touché
function readSelect(fields, id) {
  try { return fields.getStringSelectValues(id)[0]; } catch { return undefined; }
}

async function renderPreview(interaction, kind) {
  const guild = interaction.guild;
  const member = interaction.member;
  return renderWelcomeCard({
    guildId: guild.id,
    kind,
    username: member?.displayName || interaction.user.username,
    avatarUrl: interaction.user.displayAvatarURL({ extension: 'png', size: 256 }),
    serverName: guild.name,
    memberCount: guild.memberCount,
    card: getCard(guild.id, kind),
    createdTs: interaction.user.createdTimestamp,
    joinedTs: member?.joinedTimestamp
  });
}

/**
 * Ouvre l'éditeur de carte. `i` = interaction du bouton « 🎨 Carte ».
 * @param {'welcome'|'goodbye'} kind
 */
async function openCardEditor(i, kind) {
  const guildId = i.guild.id;
  const p = `wcard_${kind}_`;
  await i.deferReply({ flags: MessageFlags.Ephemeral });

  // Aperçu en direct : l'image du panneau est régénérée après chaque modification
  let n = 0;
  const buildPanel = async () => {
    const payload = { content: summary(guildId, kind), components: panelRows(kind), files: [], attachments: [] };
    try {
      const buf = await renderPreview(i, kind);
      payload.files = [new AttachmentBuilder(buf, { name: `apercu_${Date.now().toString(36)}${n++}.png` })];
    } catch (e) {
      console.error('[welcomeCardConfig] aperçu impossible :', e.message);
    }
    return payload;
  };
  const refresh = async () => i.editReply(await buildPanel()).catch(() => { });

  const msg = await i.editReply(await buildPanel());
  const collector = msg.createMessageComponentCollector({
    filter: bi => bi.user.id === i.user.id && bi.customId.startsWith(p),
    time: PANEL_TIMEOUT_MS
  });

  collector.on('collect', async bi => {
    try {
      const action = bi.customId.slice(p.length);
      const card = getCard(guildId, kind);

      // Ouvre un modal, attend sa soumission et renvoie l'interaction du modal (ou null)
      const askModal = async (suffix, title, comps) => {
        const modalId = `${p}${suffix}`;
        const modal = new ModalBuilder().setCustomId(modalId).setTitle(title);
        modal.addLabelComponents(...comps);
        await bi.showModal(modal);
        return bi.awaitModalSubmit({ time: 180000, filter: mi => mi.customId === modalId && mi.user.id === i.user.id }).catch(() => null);
      };
      const SEL_DEFAULT = 'defaut';
      const norm = v => (v === undefined ? undefined : v === SEL_DEFAULT ? null : v);

      if (action === 'text') {
        const sub = await askModal('textmodal', 'Titre de la carte', [
          textInput('title', 'Titre', card.title, { max: 40, placeholder: kind === 'goodbye' ? 'AU REVOIR' : 'BIENVENUE', desc: 'Vide = défaut · - = masquer · {user.name} {server.name}' })
        ]);
        if (!sub) return;
        patchCard(guildId, kind, { title: readText(sub.fields, 'title') || null });
        await sub.reply({ content: '✅ Titre enregistré.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'colors') {
        const DEF = { accent: '#e8510d', bg: '#121316', titleColor: '#ffffff', ringColor: card.accent || '#e8510d' };
        const shown = k => card[k] || DEF[k];
        const toInt = h => parseInt(String(h).replace('#', ''), 16);
        const resetSelect = new StringSelectMenuBuilder().setCustomId('reset_colors').setRequired(false).setMinValues(0).setMaxValues(4)
          .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Accent (orange)').setValue('accent'),
            new StringSelectMenuOptionBuilder().setLabel('Fond').setValue('bg'),
            new StringSelectMenuOptionBuilder().setLabel('Titre (blanc)').setValue('titleColor'),
            new StringSelectMenuOptionBuilder().setLabel('Contour de l\'avatar (= accent)').setValue('ringColor')
          );
        const sub = await askModal('colorsmodal', 'Couleurs', [
          buildColorLabel({ customId: 'accent', label: 'Couleur d\'accent', description: 'Barre, trait, halo', current: toInt(shown('accent')) }),
          buildColorLabel({ customId: 'bg', label: 'Couleur de fond', current: toInt(shown('bg')) }),
          buildColorLabel({ customId: 'titleColor', label: 'Couleur du titre', current: toInt(shown('titleColor')) }),
          buildColorLabel({ customId: 'ringColor', label: 'Contour de l\'avatar', current: toInt(shown('ringColor')) }),
          new LabelBuilder().setLabel('Rétablir par défaut (optionnel)').setDescription('Coche les couleurs à remettre par défaut').setStringSelectMenuComponent(resetSelect)
        ]);
        if (!sub) return;
        let resets = [];
        try { resets = sub.fields.getStringSelectValues('reset_colors'); } catch { /* absent */ }
        const vals = {};
        for (const k of ['accent', 'bg', 'titleColor', 'ringColor']) {
          if (resets.includes(k)) { vals[k] = null; continue; }
          const c = lireCouleurChamp(sub.fields, k);
          if (c === undefined) vals[k] = undefined;
          else if (c === null) vals[k] = false;
          else if (c === toInt(shown(k))) vals[k] = undefined; // inchangé
          else vals[k] = '#' + colorToHex(c).toLowerCase();
        }
        if (Object.values(vals).some(v => v === false)) {
          return sub.reply({ content: '❌ Couleur invalide.', flags: MessageFlags.Ephemeral });
        }
        patchCard(guildId, kind, vals);
        await sub.reply({ content: '✅ Couleurs enregistrées.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'avatar') {
        const sub = await askModal('avatarmodal', 'Avatar', [
          selectLabel('visible', 'Avatar du membre', [
            { label: 'Afficher', value: SEL_DEFAULT }, { label: 'Masquer', value: 'hide' }
          ], card.hideAvatar ? 'hide' : SEL_DEFAULT),
          selectLabel('shape', 'Forme', [
            { label: 'Rond', value: SEL_DEFAULT }, { label: 'Carré arrondi', value: 'arrondi' }, { label: 'Carré', value: 'carre' }
          ], card.avatarShape || SEL_DEFAULT),
          selectLabel('ring', 'Contour de l\'avatar', [
            { label: 'Affiché', value: SEL_DEFAULT }, { label: 'Masqué', value: 'hide' }
          ], card.avatarRing === false ? 'hide' : SEL_DEFAULT, 'La couleur se règle dans « Couleurs »')
        ]);
        if (!sub) return;
        const visible = readSelect(sub.fields, 'visible');
        const ring = readSelect(sub.fields, 'ring');
        patchCard(guildId, kind, {
          hideAvatar: visible === undefined ? undefined : visible === 'hide' ? true : null,
          avatarShape: norm(readSelect(sub.fields, 'shape')),
          avatarRing: ring === undefined ? undefined : ring === 'hide' ? false : null
        });
        await sub.reply({ content: '✅ Avatar enregistré.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'wm') {
        const sub = await askModal('wmmodal', 'Logo en filigrane', [
          selectLabel('show', 'Logo CoreLab en filigrane', [
            { label: 'Affiché', value: SEL_DEFAULT }, { label: 'Masqué', value: 'hide' }
          ], card.watermark === false ? 'hide' : SEL_DEFAULT),
          textInput('watermarkOpacity', 'Visibilité du logo (0-40)', card.watermarkOpacity, { max: 2, placeholder: 'Ex : 10', desc: '0 = invisible · vide = inchangé · auto = défaut (10)' })
        ]);
        if (!sub) return;
        const show = readSelect(sub.fields, 'show');
        const op = readNum(sub.fields, 'watermarkOpacity', 0, 40);
        if (op === false) {
          return sub.reply({ content: '❌ Valeur invalide. Utilise un nombre entre 0 et 40, ex. : `10`.', flags: MessageFlags.Ephemeral });
        }
        patchCard(guildId, kind, { watermark: show === undefined ? undefined : show === 'hide' ? false : null, watermarkOpacity: op });
        await sub.reply({ content: '✅ Filigrane enregistré.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'bgset') {
        const sub = await askModal('bgsetmodal', 'Assombrissement du fond', [
          textInput('bgDim', 'Assombrissement de l\'image (0-90)', card.bgDim, { max: 3, placeholder: 'Ex : 55', desc: 'Pour que le texte reste lisible · vide = inchangé · auto = défaut' })
        ]);
        if (!sub) return;
        const dim = readNum(sub.fields, 'bgDim', 0, 90);
        if (dim === false) {
          return sub.reply({ content: '❌ Valeur invalide. Utilise un nombre, ex. : `55`.', flags: MessageFlags.Ephemeral });
        }
        patchCard(guildId, kind, { bgDim: dim });
        await sub.reply({ content: '✅ Assombrissement enregistré.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'bg') {
        await bi.reply({ content: '🖼️ Envoie une image dans ce salon (60 secondes) : elle servira de fond à la carte. Taille max 8 Mo (PNG, JPG, WebP ; un GIF utilisera sa première image).', flags: MessageFlags.Ephemeral });
        const imgCollector = bi.channel.createMessageCollector({
          filter: m => m.author.id === i.user.id && m.attachments.size > 0,
          time: 60000,
          max: 1
        });
        imgCollector.on('collect', async m => {
          const att = m.attachments.first();
          const extFromType = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[att.contentType?.split(';')[0]];
          if (!extFromType) return bi.followUp({ content: '❌ Ce n\'est pas une image valide (PNG, JPG, WebP ou GIF).', flags: MessageFlags.Ephemeral });
          if (att.size > MAX_BG_SIZE) return bi.followUp({ content: `❌ Image trop lourde (${(att.size / 1024 / 1024).toFixed(1)} Mo, max 8 Mo).`, flags: MessageFlags.Ephemeral });
          try {
            const res = await fetch(att.url);
            const buffer = Buffer.from(await res.arrayBuffer());
            fs.mkdirSync(CARD_BG_DIR, { recursive: true });
            removeBackground(guildId, kind);
            fs.writeFileSync(path.join(CARD_BG_DIR, `${guildId}_${kind}.${extFromType}`), buffer);
            await bi.followUp({ content: '✅ Image de fond enregistrée.', flags: MessageFlags.Ephemeral });
            refresh();
          } catch (e) {
            console.error('Image de fond de carte non enregistrée :', e.message);
            await bi.followUp({ content: '❌ Erreur lors de l\'enregistrement.', flags: MessageFlags.Ephemeral });
          }
        });
        imgCollector.on('end', collected => {
          if (collected.size === 0) bi.followUp({ content: '⏱️ Temps écoulé, aucune image reçue.', flags: MessageFlags.Ephemeral }).catch(() => { });
        });
        return;
      }

      if (action === 'bgdel') {
        removeBackground(guildId, kind);
        await bi.reply({ content: '✅ Image de fond retirée.', flags: MessageFlags.Ephemeral });
        return refresh();
      }

      if (action === 'reset') {
        patchCard(guildId, kind, Object.fromEntries(Object.keys(card).map(k => [k, null])));
        removeBackground(guildId, kind);
        await bi.reply({ content: '✅ Carte réinitialisée (rendu par défaut).', flags: MessageFlags.Ephemeral });
        return refresh();
      }
    } catch (e) {
      console.error('[welcomeCardConfig]', e.message);
      const payload = { content: '❌ Une erreur est survenue.', flags: MessageFlags.Ephemeral };
      if (bi.deferred || bi.replied) bi.followUp(payload).catch(() => { }); else bi.reply(payload).catch(() => { });
    }
  });

  collector.on('end', () => { i.editReply({ components: [] }).catch(() => { }); });
}

module.exports = { openCardEditor, getCard };