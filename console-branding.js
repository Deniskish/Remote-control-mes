'use strict';

const productName = 'Hotkeys';

// Автодеплой сохраняет config.json. Меняем только прежние стандартные подписи
// при выводе, чтобы не менять домен, параметры подписи агента и адреса ссылок.
function displayName(title) {
    return typeof title === 'string' && /^(?:FronControl|FyControl|MyCenter)$/i.test(title.trim()) ? productName : title;
}

function consoleTitle(domain) {
    return displayName(domain.title) ?? productName;
}

function displayFooter(text) {
    if (typeof text !== 'string') return text;
    return text.replace(/^(FronControl|FyControl|MyCenter)(?= (?:is based on the MeshCentral and MeshAgent|создан на основе проектов MeshCentral и MeshAgent))/i, productName);
}

module.exports = { consoleTitle, displayName, displayFooter };
