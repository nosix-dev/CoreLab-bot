'use strict';
// Discord met toujours une barre sur un embed classique : on envoie donc les embeds
// en Containers (Components V2), au moment où discord.js prépare le message.
const d = require('discord.js');
const { containerFromEmbed } = require('./componentsV2');

const CV2 = d.MessageFlags.IsComponentsV2;
const EXISTANT = Symbol('messageExistant');
const ID_TEXTE = 989999, ID_BOITE = 990000; // marque les messages convertis (reste après redémarrage)
// Messages dont le bot relit l'embed ensuite : ils restent classiques.
const GARDER = /^(sanct:[vr]:|surv_c_|na:|ticketrate:)/;
const memoire = new Map(); // jeton d'interaction -> composants de la réponse convertie

const json = c => (typeof c?.toJSON === 'function' ? c.toJSON() : c);
const estConverti = comps => comps.some(c => c.id === ID_TEXTE || (c.id >= ID_BOITE && c.id < ID_BOITE + 20));
const texte = content => ({ type: 10, id: ID_TEXTE, content: String(content) });
const tous = list => list.flatMap(c => [c, ...tous(c.components || []), ...(c.accessory ? [c.accessory] : [])]);

function fichiersAffiches(payload, embeds) {
  const urls = new Set(embeds.flatMap(e => [e.image?.url, e.thumbnail?.url, e.author?.icon_url]));
  return (payload.options.files || []).every(f => {
    const nom = f?.name || (typeof f === 'string' ? f : f?.attachment);
    return typeof nom === 'string' && urls.has(`attachment://${nom.split(/[\\/]/).pop()}`);
  });
}

function mentions(content, base) {
  const texteBrut = content || '';
  const permis = type => !base || base.parse?.includes(type);
  const ids = (re, type) => [...new Set([...texteBrut.matchAll(re)].map(m => m[1]))]
    .filter(id => permis(type) || base[type]?.includes(id)).slice(0, 100);
  return {
    parse: /@(everyone|here)/.test(texteBrut) && permis('everyone') ? ['everyone'] : [],
    users: ids(/<@!?(\d+)>/g, 'users'),
    roles: ids(/<@&(\d+)>/g, 'roles'),
    replied_user: base?.replied_user,
  };
}

function convertir(payload) {
  const body = payload.body, options = payload.options, cible = payload.target;
  // Les webhooks de salon n'acceptent pas tous les Components V2 : on n'y touche pas.
  const interaction = cible instanceof d.BaseInteraction || cible instanceof d.InteractionWebhook;
  if (!interaction && (cible instanceof d.Webhook || cible instanceof d.WebhookClient)) return;
  if (options[Symbol.for('embedClassique')]) return; // embed demandé tel quel
  if (options.poll || options.stickers?.length || options.forward) return;

  let existant = options[EXISTANT];
  if (existant === undefined && payload.isMessage && !options.reply) existant = cible;
  const anciens = (existant?.components || []).map(json);
  const dejaConverti = estConverti(anciens);
  const donnes = body.components;
  if (donnes?.some(c => c.type !== 1)) return; // message déjà construit en Components V2 par le code
  const embeds = body.embeds;
  if (!dejaConverti && !embeds?.length) return;
  if (!dejaConverti && existant?.flags?.has?.(CV2)) return;
  if (tous(donnes || []).some(c => GARDER.test(c.custom_id || ''))) return;
  if (embeds?.length && !fichiersAffiches(payload, embeds)) return; // un fichier joint deviendrait invisible

  const edition = !!existant;
  let content = body.content;
  if (content === undefined && edition && !dejaConverti) content = existant.content;
  const textes = content === undefined ? anciens.filter(c => c.type === 10) : content ? [texte(content)] : [];
  const boites = embeds === undefined
    ? anciens.filter(c => c.type !== 1 && c.type !== 10)
    : embeds.map((e, i) => ({ ...containerFromEmbed(e, { inlineFields: true }).toJSON(), id: ID_BOITE + i }));
  const lignes = donnes ?? anciens.filter(c => c.type === 1);
  const components = [...textes, ...boites, ...lignes];
  const liste = tous(components);
  const longueur = liste.reduce((n, c) => n + (c.type === 10 ? c.content.length : 0), 0);
  if (!components.length || liste.length > 40 || longueur > 4000) return; // limites Discord : on garde l'embed

  body.allowed_mentions = mentions(content, body.allowed_mentions);
  body.components = components;
  body.flags = (body.flags || 0) | CV2;
  if (edition || options[EXISTANT] === null) { body.content = null; body.embeds = []; }
  else { delete body.content; delete body.embeds; }
}

const resoudre = d.MessagePayload.prototype.resolveBody;
d.MessagePayload.prototype.resolveBody = function () {
  if (this.body) return this;
  resoudre.call(this);
  try { convertir(this); } catch (e) { console.error('[noEmbedBar]', e.message); }
  const jeton = this.options[Symbol.for('jeton')];
  if (jeton && this.body.flags & CV2 && estConverti((this.body.components || []).map(json))) {
    memoire.set(jeton, this.body.components);
    if (memoire.size > 1000) memoire.delete(memoire.keys().next().value);
  }
  return this;
};

const enObjet = o => (typeof o === 'string' ? { content: o } : o);
function envelopper(Classe, nom, preparer) {
  const original = Classe?.prototype?.[nom];
  if (!original) return;
  Classe.prototype[nom] = function (...args) { return original.apply(this, preparer.call(this, args)); };
}

// reply / update / editReply : on note le jeton et, pour une mise à jour, le message visé.
for (const Classe of [d.ChatInputCommandInteraction, d.UserContextMenuCommandInteraction,
  d.MessageContextMenuCommandInteraction, d.ButtonInteraction, d.StringSelectMenuInteraction,
  d.UserSelectMenuInteraction, d.RoleSelectMenuInteraction, d.ChannelSelectMenuInteraction,
  d.MentionableSelectMenuInteraction, d.ModalSubmitInteraction]) {
  const marquer = (self, options, existant) => {
    if (options instanceof d.MessagePayload) return options;
    const o = { ...enObjet(options), [Symbol.for('jeton')]: self.token };
    if (existant !== undefined) o[EXISTANT] = existant;
    return o;
  };
  envelopper(Classe, 'reply', function ([o, ...r]) { return [marquer(this, o), ...r]; });
  envelopper(Classe, 'update', function ([o, ...r]) { return [marquer(this, o, this.message || null), ...r]; });
  envelopper(Classe, 'deferReply', function (args) { this.reponseDifferee = true; return args; });
  envelopper(Classe, 'editReply', function ([o, ...r]) {
    const convertie = memoire.get(this.token);
    const existant = o?.message || (convertie ? { components: convertie, flags: new d.MessageFlagsBitField(CV2) }
      : (!this.reponseDifferee && this.message) || null);
    return [marquer(this, o, existant), ...r];
  });
}

// webhook d'interaction : modification d'un followUp passé en objet Message.
envelopper(d.InteractionWebhook, 'editMessage', function ([message, o]) {
  if (o instanceof d.MessagePayload) return [message, o];
  const options = { ...enObjet(o) };
  if (options[EXISTANT] === undefined) options[EXISTANT] = typeof message === 'object' ? message : null;
  return [message, options];
});
