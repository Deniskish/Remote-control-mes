'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const handlebars = require('handlebars');
const { objKeysToLower } = require('../common');
const { resolveConsoleFeatures } = require('../console-features');

// Используем то же преобразование имён, что и при загрузке config.json.
function resolve(features) {
    return resolveConsoleFeatures(objKeysToLower({ features }).features);
}

test('existing installs and the work template retain the full console', () => {
    const full = { mes: true, monitoring: true, multiScreen: true, scripts: true };
    assert.deepEqual(resolve(), full);
    const template = require('../deploy/config.production.template.json');
    assert.deepEqual(resolve({ ...template.settings.features }), full);
});

test('equipment monitoring requires MES, while the workspace works independently', () => {
    const personal = { mes: false, monitoring: false, multiScreen: true, scripts: true };
    assert.deepEqual(resolve({}), personal);
    assert.equal(resolve({ scripts: false }).scripts, false);
    assert.equal(resolve({ multiScreen: false, scripts: true }).scripts, false);
    assert.deepEqual(resolve({ mes: false, monitoring: true }), personal);
    assert.deepEqual(resolve({ mes: 'false', monitoring: true }), personal);
    assert.equal(resolve({ mes: true, monitoring: 'false' }).monitoring, false);
    assert.deepEqual(resolve({ mes: true, multiScreen: false }), { mes: true, monitoring: true, multiScreen: false, scripts: false });
    assert.deepEqual(resolve({ mes: true, monitoring: false }), { mes: true, monitoring: false, multiScreen: true, scripts: true });
});

for (const view of ['default', 'default3']) {
    test(view + ' renders working navigation for every combination of modules', () => {
        const render = handlebars.compile(fs.readFileSync(path.join(__dirname, '../views', view + '.handlebars'), 'utf8'));
        const withoutScripts = render({ consoleFeatures: resolve({ scripts: false }), pluginHandler: 'null' });
        assert.ok(withoutScripts.includes('scripts/mes-hub.js'));
        assert.ok(!withoutScripts.includes('scripts/device-reports.js'));
        for (const mes of [true, false]) {
            for (const monitoring of [true, false]) {
                for (const multiScreen of [true, false]) {
                    const consoleFeatures = resolve({ mes, monitoring, multiScreen });
                    const page = render({ consoleFeatures, pluginHandler: 'null' });
                    assert.ok(page.includes('scripts/console-common.js'));
                    assert.equal(page.includes('scripts/mes-hub.js'), multiScreen);
                    assert.equal(page.includes('scripts/device-reports.js'), multiScreen);
                    assert.equal(page.includes('styles/mes-hub.css'), multiScreen);
                    if (multiScreen) assert.ok(page.includes('data-mes="' + mes + '"'));
                    for (const marker of ['monitoring-ui.js', 'monitoring.css', 'MainMenuMonitoring', 'LeftMenuMonitoring', 'id=p7 ', 'monitoringMachineGrid', 'monitoringSetActive']) {
                        assert.equal(page.includes(marker), mes && monitoring, marker);
                    }
                    if (view === 'default3') assert.equal(page.includes('data-action="monitoring"'), mes && monitoring);
                    // Условия Handlebars меняют и HTML, и встроенный JS. Проверяем
                    // синтаксис результата без исполнения кода пользовательской сессии.
                    const script = Array.from(page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))
                        .find(match => match[1].includes('function go(x, event)'))[1];
                    new vm.Script(script);
                    assert.equal(script.includes('if (x == 7) x = 1;'), !(mes && monitoring));
                }
            }
        }
    });
}
