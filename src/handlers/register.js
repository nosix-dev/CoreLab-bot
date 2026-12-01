const { REST, Routes } = require('discord.js');
const { loadCommands } = require('./loadCommands');
const { localizeCommandMetadata, commandLanguage } = require('../core/commandLocalizations');

let watching = false;
let lastLanguage = null;

async function registerCommands(client) {
    loadCommands(client);
    const language = commandLanguage();
    const body = localizeCommandMetadata([...client.commands.values()].map(c => c.data.toJSON()), { language });
    const rest = new REST({ version: '10' }).setToken(client.token || process.env.TOKEN2 || process.env.TOKEN);
    const appId = client.application?.id || client.user?.id;
    if (!appId) {
        console.error('❌ Impossible de récupérer l\'ID de l\'application, synchronisation annulée.');
        return;
    }
    await rest.put(Routes.applicationCommands(appId), { body });
    lastLanguage = language;
    console.log(`✅  ${body.length} commandes synchronisées (descriptions : ${language === 'en' ? 'English' : 'Français + English'})`);
    watchCommandLanguage(client);
}

// Les descriptions suivent la langue du propriétaire (COMMAND_LANGUAGE ou serveur SUPPORT_GUILD_ID) :
// si elle change (/langue, /settings, dashboard), les commandes sont resynchronisées automatiquement.
function watchCommandLanguage(client) {
    if (watching) return;
    watching = true;
    const timer = setInterval(() => {
        try {
            if (commandLanguage() === lastLanguage) return;
            registerCommands(client).catch(e => console.error('❌ Resynchronisation des commandes (langue) :', e.message));
        } catch (e) { console.error('❌ Surveillance de la langue des commandes :', e.message); }
    }, 30000);
    timer.unref?.();
}

module.exports = { registerCommands };
