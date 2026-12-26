'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { consoleTitle, displayName, displayFooter } = require('../console-branding');
const template = require('../deploy/config.production.template.json');

test('new and existing installations display Hotkeys without rewriting domain configuration', () => {
    assert.equal(template.domains[''].title, 'Hotkeys');
    assert.equal(consoleTitle({}), 'Hotkeys');
    for (const title of ['FronControl', 'FyControl', 'MyCenter']) {
        const domain = Object.freeze({ title });
        assert.equal(consoleTitle(domain), 'Hotkeys');
        assert.equal(displayName(title), 'Hotkeys');
        assert.equal(displayFooter(title + ' is based on the MeshCentral and MeshAgent open-source projects.'),
            'Hotkeys is based on the MeshCentral and MeshAgent open-source projects.');
        assert.equal(displayFooter(template.domains[''].footer.replace('Hotkeys', title)), template.domains[''].footer);
    }
});

test('custom names and footer links are preserved', () => {
    const title = 'FronControl Lab';
    const footer = '<a href="https://froncontrol.ru/">FronControl Lab</a>';
    assert.equal(consoleTitle({ title }), title);
    assert.equal(displayFooter(footer), footer);
    assert.equal(displayFooter(''), '');
});
