"use strict";

const { obtenirConfigGuilde, persister } = require("./config");
const { englishName } = require("./commandLocalizations");

function settingsOf(guildId) {
  const value = obtenirConfigGuilde(guildId).command_settings;
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function ruleOf(value) {
  if (typeof value === "boolean") return { enabled: value, roleIds: [], channelIds: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: true, roleIds: [], channelIds: [] };
  return {
    enabled: value.enabled !== false,
    roleIds: Array.isArray(value.roleIds) ? value.roleIds.map(String) : [],
    channelIds: Array.isArray(value.channelIds) ? value.channelIds.map(String) : []
  };
}

function isEnabledIn(settings, path) {
  const parts = path.split("/");
  return parts.every((_, index) => ruleOf(settings[parts.slice(0, index + 1).join("/")]).enabled);
}

function restrictionsAllow(member, channelId, rule) {
  if (!rule.roleIds.length && !rule.channelIds.length) return true;
  const permissions = member?.permissions;
  if (permissions?.has?.("Administrator") || permissions?.has?.("ManageGuild")) return true;
  const roles = member?.roles?.cache;
  const roleMatch = !rule.roleIds.length || rule.roleIds.some(id => roles?.has?.(id));
  const channelMatch = !rule.channelIds.length || rule.channelIds.includes(String(channelId || ""));
  return roleMatch && channelMatch;
}

function commandPaths(commands, parents = [], result = []) {
  for (const command of commands) {
    const path = [...parents, command.name];
    result.push({
      path: path.join("/"),
      name: englishName(path),
      description: String(command.description || ""),
      type: command.type === 2 ? "group" : command.type === 1 ? "subcommand" : "command"
    });
    const children = (command.options || []).filter(option => option.type === 1 || option.type === 2);
    if (children.length) commandPaths(children, path, result);
  }
  return result;
}

function definitions(client) {
  return commandPaths([...client.commands.values()].map(command => command.data.toJSON()));
}

function listCommands(client, guildId) {
  const settings = settingsOf(guildId);
  const all = definitions(client);
  const slash = all.map(command => {
    const rule = ruleOf(settings[command.path]);
    const enabled = isEnabledIn(settings, command.path);
    const hasChildren = all.some(other => other.path.startsWith(`${command.path}/`));
    return { ...command, enabled, canToggle: !hasChildren, roleIds: rule.roleIds, channelIds: rule.channelIds };
  });
  const prefix = require("./guildPrefix").get(guildId);
  const textCommands = Object.keys(client.prefixCommands || {}).sort().map(name => ({
    path: `prefix:${name}`,
    name: `${prefix}${name}`,
    description: "Commande textuelle",
    type: "prefix",
    enabled: ruleOf(settings[`prefix:${name}`]).enabled,
    canToggle: true,
    roleIds: ruleOf(settings[`prefix:${name}`]).roleIds,
    channelIds: ruleOf(settings[`prefix:${name}`]).channelIds
  }));
  return [...slash, ...textCommands];
}

function validateSettings(client, guildId, settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return "Réglages de commandes invalides.";
  }
  const guild = client.guilds.cache.get(String(guildId));
  if (!guild) return "Serveur introuvable.";
  const all = definitions(client);
  const validPaths = new Set(all.filter(command =>
    !all.some(other => other.path.startsWith(`${command.path}/`))
  ).map(command => command.path));
  for (const name of Object.keys(client.prefixCommands || {})) validPaths.add(`prefix:${name}`);
  for (const [path, enabled] of Object.entries(settings)) {
    if (!validPaths.has(path)) return `Commande inconnue : ${path}.`;
    const rule = typeof enabled === "boolean" ? { enabled, roleIds: [], channelIds: [] } : enabled;
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || typeof rule.enabled !== "boolean") {
      return `Réglages invalides pour ${path}.`;
    }
    for (const [key, collection, lookup] of [
      ["roleIds", guild.roles.cache, "rôle"],
      ["channelIds", guild.channels.cache, "salon"]
    ]) {
      const ids = rule[key] === undefined ? [] : rule[key];
      if (!Array.isArray(ids) || ids.length > 25) return `Liste de ${lookup}s invalide pour ${path}.`;
      if (new Set(ids.map(String)).size !== ids.length) return `Doublon dans la liste de ${lookup}s pour ${path}.`;
      for (const id of ids.map(String)) {
        const item = collection.get(id);
        if (!item || (key === "roleIds" && item.id === guild.id)) return `${lookup} introuvable pour ${path}.`;
      }
    }
  }
  return null;
}

function saveSettings(guildId, settings) {
  const config = obtenirConfigGuilde(guildId);
  config.command_settings = {};
  for (const [path, value] of Object.entries(settings)) {
    const rule = ruleOf(value);
    if (!rule.enabled || rule.roleIds.length || rule.channelIds.length) {
      config.command_settings[path] = rule;
    }
  }
  persister("configuration");
}

function isEnabled(interaction) {
  if (!interaction?.guildId) return true;
  const parts = [interaction.commandName];
  const options = interaction.options;
  if (options) {
    const group = options.getSubcommandGroup(false);
    if (group) parts.push(group);
    const subcommand = options.getSubcommand(false);
    if (subcommand) parts.push(subcommand);
  }
  const settings = settingsOf(interaction.guildId);
  if (!isEnabledIn(settings, parts.join("/"))) return false;
  return restrictionsAllow(interaction.member, interaction.channelId, ruleOf(settings[parts.join("/")]));
}

function isPrefixEnabled(guildId, name) {
  return ruleOf(settingsOf(guildId)[`prefix:${name}`]).enabled;
}

function isPrefixAllowed(message, name) {
  if (!message?.guildId) return true;
  const rule = ruleOf(settingsOf(message.guildId)[`prefix:${name}`]);
  return rule.enabled && restrictionsAllow(message.member, message.channelId, rule);
}

// Même règle que pour les commandes slash, pour une action désignée par son chemin (clic droit).
function isPathAllowed(interaction, path) {
  const settings = settingsOf(interaction.guildId);
  return isEnabledIn(settings, path) && path.split("/").every((_, i, parts) =>
    restrictionsAllow(interaction.member, interaction.channelId, ruleOf(settings[parts.slice(0, i + 1).join("/")])));
}

module.exports = {
  isPathAllowed,
  listCommands,
  validateSettings,
  saveSettings,
  isEnabled,
  isPrefixEnabled,
  isPrefixAllowed
};
