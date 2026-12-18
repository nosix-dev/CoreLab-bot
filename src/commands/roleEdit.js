// /role modifier — modifier un rôle : nom, couleur, affichage séparé, mentionnable et permissions.
// Panneau privé (visible par toi seul) : on prépare les changements, puis « Appliquer ».
// Réservé aux membres qui ont « Gérer les rôles » : on ne peut toucher qu'aux rôles situés
// sous son propre rôle le plus haut, et n'accorder que des permissions que l'on possède soi-même.

const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  LabelBuilder,
  StringSelectMenuOptionBuilder
} = require('discord.js');
const { buildColorLabel, lireCouleurChamp } = require('../core/colorPalette');
const rp = require('../core/rolePerms');

const safeName = r => String(r || '').replace(/@/g, '@\u200b');
const yn = v => (v ? '✅ oui' : '❌ non');

const roleEdit = {
  data: new SlashCommandBuilder()
    .setName('role-modifier')
    .setDescription('Modifier un rôle : nom, couleur, permissions')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addRoleOption(o => o
      .setName('role')
      .setDescription('Le rôle à modifier')
      .setRequired(true))
    .addStringOption(o => o
      .setName('nom')
      .setDescription('Nouveau nom du rôle (100 caractères max)')
      .setMaxLength(100)
      .setRequired(false))
    .addStringOption(o => o
      .setName('couleur')
      .setDescription('Nouvelle couleur en hexadécimal (ex : #E8510D) — « aucune » pour la retirer')
      .setRequired(false)),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: '❌ Cette commande doit être utilisée dans un serveur.', flags: MessageFlags.Ephemeral });
    }
    const guild = interaction.guild;
    const actor = interaction.member;
    await guild.roles.fetch().catch(() => { });

    const picked = interaction.options.getRole('role');
    const role = guild.roles.cache.get(picked.id);
    if (!role) return interaction.reply({ content: '❌ Rôle introuvable.', flags: MessageFlags.Ephemeral });

    const blocked = rp.roleEditError(guild, actor, role);
    if (blocked) return interaction.reply({ content: `❌ ${blocked}`, flags: MessageFlags.Ephemeral });

    const isEveryone = role.id === guild.id;
    const baseline = () => ({
      name: role.name,
      color: role.color,
      hoist: role.hoist,
      mentionable: role.mentionable,
      perms: BigInt(role.permissions.bitfield)
    });
    let pending = baseline();

    // Options rapides de la commande
    const quickName = interaction.options.getString('nom');
    const quickColor = interaction.options.getString('couleur');
    if (!isEveryone && quickName !== null) {
      const n = quickName.trim();
      if (!n) return interaction.reply({ content: '❌ Le nom ne peut pas être vide.', flags: MessageFlags.Ephemeral });
      pending.name = n.slice(0, 100);
    }
    if (!isEveryone && quickColor !== null) {
      const c = rp.parseColor(quickColor);
      if (c === null) {
        return interaction.reply({ content: '❌ Couleur invalide. Utilise un code hexadécimal, ex. : `#E8510D` (ou « aucune »).', flags: MessageFlags.Ephemeral });
      }
      pending.color = c;
    }

    let view = 'main';          // 'main' | 'perms'
    let group = rp.GROUPS[0].id;
    let note = '';              // message d'information affiché une fois
    const reason = `Modifié via /role modifier par ${interaction.user.tag}`;

    const changes = () => {
      const base = baseline();
      const list = [];
      if (pending.name !== base.name) list.push('nom');
      if (pending.color !== base.color) list.push('couleur');
      if (pending.hoist !== base.hoist) list.push('affichage séparé');
      if (pending.mentionable !== base.mentionable) list.push('mentionnable');
      if (pending.perms !== base.perms) list.push('permissions');
      return list;
    };

    const permSummary = () => {
      const keys = rp.bitsToKeys(pending.perms);
      const danger = rp.PERMS.filter(p => p.danger && keys.includes(p.key));
      return `${keys.length} activée(s)${danger.length ? ` — ⚠️ sensibles : ${danger.map(p => p.label).join(', ')}` : ''}`;
    };

    const render = () => {
      const base = baseline();
      const diff = (a, b, fmt = x => x) => (a === b ? fmt(a) : `${fmt(b)} → **${fmt(a)}**`);
      const colorFmt = c => (c ? `\`${rp.hexOf(c)}\`` : '*aucune*');
      const changed = changes();

      if (view === 'perms') {
        const list = rp.inGroup(group);
        const g = rp.GROUPS.find(x => x.id === group);
        const header = `🔑 **Permissions de ${safeName(role.name)}** — ${g.emoji} ${g.label}\n${permSummary()}` +
          (note ? `\n\n${note}` : '') +
          '\n\n*Coche les permissions à activer, décoche celles à retirer. Rien n’est appliqué avant « Appliquer ».*';
        return {
          content: header,
          components: [
            new ActionRowBuilder().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId('roleedit_group')
                .setPlaceholder('Catégorie de permissions')
                .addOptions(rp.GROUPS.map(x => ({
                  label: x.label,
                  value: x.id,
                  emoji: x.emoji,
                  default: x.id === group
                })))
            ),
            new ActionRowBuilder().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId('roleedit_perms')
                .setPlaceholder('Permissions')
                .setMinValues(0)
                .setMaxValues(list.length)
                .addOptions(list.map(p => ({
                  label: p.label.slice(0, 100),
                  value: p.key,
                  description: p.danger ? '⚠️ Permission sensible' : undefined,
                  default: (pending.perms & p.bit) === p.bit
                })))
            ),
            new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId('roleedit_back').setLabel('⬅️ Retour').setStyle(ButtonStyle.Secondary),
              new ButtonBuilder().setCustomId('roleedit_apply').setLabel(`✅ Appliquer${changed.length ? ` (${changed.length})` : ''}`).setStyle(ButtonStyle.Success).setDisabled(!changed.length)
            )
          ],
          allowedMentions: { parse: [] }
        };
      }

      const lines = [
        `🎭 **Modifier le rôle** ${safeName(role.name)}${isEveryone ? ' *(@everyone : seules les permissions se modifient)*' : ''}`,
        '',
        `**Nom :** ${diff(pending.name, base.name, safeName)}`,
        `**Couleur :** ${diff(pending.color, base.color, colorFmt)}`,
        `**Affiché séparément :** ${diff(pending.hoist, base.hoist, yn)}`,
        `**Mentionnable :** ${diff(pending.mentionable, base.mentionable, yn)}`,
        `**Permissions :** ${permSummary()}${pending.perms !== base.perms ? ' *(modifiées)*' : ''}`,
        `**Membres :** ${role.members.size}`
      ];
      if (note) lines.push('', note);
      lines.push('', changed.length ? `✏️ À appliquer : ${changed.join(', ')}.` : '*Aucun changement pour l’instant.*');

      return {
        content: lines.join('\n'),
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('roleedit_namecolor').setLabel('✏️ Nom & couleur').setStyle(ButtonStyle.Primary).setDisabled(isEveryone),
            new ButtonBuilder().setCustomId('roleedit_hoist').setLabel(pending.hoist ? '📌 Séparé : oui' : '📌 Séparé : non').setStyle(ButtonStyle.Secondary).setDisabled(isEveryone),
            new ButtonBuilder().setCustomId('roleedit_mention').setLabel(pending.mentionable ? '🔔 Mentionnable : oui' : '🔔 Mentionnable : non').setStyle(ButtonStyle.Secondary).setDisabled(isEveryone),
            new ButtonBuilder().setCustomId('roleedit_perms_open').setLabel('🔑 Permissions').setStyle(ButtonStyle.Primary)
          ),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('roleedit_apply').setLabel('✅ Appliquer').setStyle(ButtonStyle.Success).setDisabled(!changed.length),
            new ButtonBuilder().setCustomId('roleedit_reset').setLabel('♻️ Annuler les changements').setStyle(ButtonStyle.Secondary).setDisabled(!changed.length),
            new ButtonBuilder().setCustomId('roleedit_close').setLabel('❌ Fermer').setStyle(ButtonStyle.Secondary)
          )
        ],
        allowedMentions: { parse: [] }
      };
    };

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const message = await interaction.editReply(render());

    const collector = message.createMessageComponentCollector({
      filter: i => i.user.id === interaction.user.id,
      time: 600000
    });

    collector.on('collect', async i => {
      try {
        note = '';

        if (i.customId === 'roleedit_group') {
          group = i.values[0];
          return i.update(render());
        }

        if (i.customId === 'roleedit_perms') {
          const base = baseline();
          const wanted = new Set(i.values);
          let next = pending.perms;
          for (const p of rp.inGroup(group)) {
            if (wanted.has(p.key)) next |= p.bit;
            else next &= ~p.bit;
          }
          // Permissions ajoutées par rapport à l'état d'origine : on vérifie le droit de les accorder
          const refused = rp.grantError(guild, actor, base.perms, next);
          if (refused) {
            // On annule seulement les ajouts interdits, le reste de la sélection est conservé
            const { refusedActor, refusedBot } = rp.ungrantable(guild, actor, base.perms, next);
            const bad = new Set([...refusedActor, ...refusedBot]);
            for (const p of rp.PERMS) if (bad.has(p.label)) next &= ~p.bit;
            note = `⚠️ ${refused}`;
          }
          pending.perms = next;
          return i.update(render());
        }

        switch (i.customId) {
          case 'roleedit_perms_open':
            view = 'perms';
            return i.update(render());

          case 'roleedit_back':
            view = 'main';
            return i.update(render());

          case 'roleedit_hoist':
            pending.hoist = !pending.hoist;
            return i.update(render());

          case 'roleedit_mention':
            pending.mentionable = !pending.mentionable;
            return i.update(render());

          case 'roleedit_reset':
            pending = baseline();
            return i.update(render());

          case 'roleedit_close':
            collector.stop('close');
            return i.update({ content: '❌ Panneau fermé, rien n’a été modifié.', components: [] });

          case 'roleedit_namecolor': {
            const modal = new ModalBuilder().setCustomId('roleedit_modal').setTitle('Nom et couleur du rôle');
            const nameInput = new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short)
              .setRequired(true).setMaxLength(100).setValue(pending.name.slice(0, 100));
            const noneSelect = new StringSelectMenuBuilder().setCustomId('color_none').setRequired(false).setMinValues(0).setMaxValues(1)
              .addOptions(new StringSelectMenuOptionBuilder().setLabel('Retirer la couleur du rôle').setValue('none'));
            modal.addLabelComponents(
              new LabelBuilder().setLabel('Nom du rôle').setTextInputComponent(nameInput),
              buildColorLabel({ customId: 'color', label: 'Couleur du rôle', current: pending.color || 0 }),
              new LabelBuilder().setLabel('Sans couleur (optionnel)').setStringSelectMenuComponent(noneSelect)
            );
            await i.showModal(modal);
            const sub = await i.awaitModalSubmit({
              time: 180000,
              filter: s => s.customId === 'roleedit_modal' && s.user.id === i.user.id
            }).catch(() => null);
            if (!sub) return;
            const name = sub.fields.getTextInputValue('name').trim();
            let removeColor = false;
            try { removeColor = sub.fields.getStringSelectValues('color_none').includes('none'); } catch { /* absent */ }
            const picked = lireCouleurChamp(sub.fields, 'color');
            const color = removeColor ? 0 : picked === undefined ? pending.color : picked;
            if (!name) note = '⚠️ Le nom ne peut pas être vide : il n’a pas été changé.';
            else pending.name = name.slice(0, 100);
            if (color === null) note = `${note ? note + '\n' : ''}⚠️ Couleur invalide : elle n’a pas été changée.`;
            else pending.color = color;
            return sub.update(render());
          }

          case 'roleedit_apply': {
            const changed = changes();
            if (!changed.length) return i.update(render());

            // On re-vérifie tout au moment d'appliquer (la hiérarchie a pu changer entre-temps)
            await guild.roles.fetch().catch(() => { });
            const fresh = guild.roles.cache.get(role.id);
            const freshActor = await guild.members.fetch(actor.id).catch(() => null);
            const err = !fresh ? 'Le rôle n’existe plus.' : rp.roleEditError(guild, freshActor, fresh);
            if (err) {
              note = `❌ ${err}`;
              return i.update(render());
            }
            const base = BigInt(fresh.permissions.bitfield);
            const gErr = rp.grantError(guild, freshActor, base, pending.perms);
            if (gErr) {
              note = `❌ ${gErr}`;
              return i.update(render());
            }

            const data = {};
            if (!isEveryone) {
              if (pending.name !== fresh.name) data.name = pending.name;
              if (pending.color !== fresh.color) data.color = pending.color;
              if (pending.hoist !== fresh.hoist) data.hoist = pending.hoist;
              if (pending.mentionable !== fresh.mentionable) data.mentionable = pending.mentionable;
            }
            if (pending.perms !== base) data.permissions = pending.perms;

            await i.deferUpdate();
            try {
              await fresh.edit({ ...data, reason });
            } catch (e) {
              console.error('[role-modifier] Erreur :', e.message);
              note = `❌ Discord a refusé la modification : ${e.message}`;
              return interaction.editReply(render());
            }
            collector.stop('done');
            console.log(`[role-modifier] ${interaction.user.tag} a modifié le rôle ${fresh.name} (${changed.join(', ')}) sur ${guild.name}.`);
            return interaction.editReply({
              content: `✅ Rôle **${safeName(fresh.name)}** modifié : ${changed.join(', ')}.`,
              components: [],
              allowedMentions: { parse: [] }
            });
          }
        }
      } catch (e) {
        console.error('[role-modifier] interaction :', e.message);
      }
    });

    collector.on('end', (_, endReason) => {
      if (endReason === 'time') {
        interaction.editReply({ content: '⏱️ Temps écoulé, rien n’a été modifié.', components: [] }).catch(() => { });
      }
    });
  }
};

module.exports = [roleEdit];
