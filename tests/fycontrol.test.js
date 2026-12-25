'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function read(file) {
    return fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
}

test('map respects the domain setting and skips invalid locations on Windows', () => {
    const source = read('public/scripts/mes-hub.js');
    const context = { features: 0 };
    vm.runInNewContext(source.slice(source.indexOf('function point('), source.indexOf('function editLocation(')), context);
    const pc = { agent: { id: 4 }, conn: 1, userloc: '55.75,37.62,123', iploc: '50,40,123' };
    assert.equal(context.point(pc), null);
    context.features = 0x8000;
    assert.equal(context.point(pc).lat, 55.75);
    const offline = { agent: pc.agent, conn: 0, localiploc: '51.51,-0.09', iploc: '1,2' };
    assert.equal(context.point(offline).key, 'localiploc');
    assert.equal(context.point({ ...offline, wifiloc: '3,4' }).key, 'wifiloc');
    assert.equal(context.point({ ...offline, gpsloc: '3,4', userloc: '5,6' }).key, 'userloc');
    assert.equal(context.point({ ...pc, userloc: '91,181' }).lon, 40);
    assert.equal(context.point({ ...pc, userloc: '0,0' }).lat, 0);
    assert.ok(!context.point({ agent: pc.agent, conn: 1, gpsloc: ',,' }));
});

for (const view of ['default', 'default3']) {
    test(view + ' allows saved RDP credentials but rejects an empty new username', () => {
        const source = read('views/' + view + '.handlebars');
        const fields = { d2user: { value: '  ' }, d2mode: { value: '1' } };
        let enabled, visible;
        const context = {
            currentNode: {},
            Q: id => fields[id],
            QE: (id, value) => { enabled = value; },
            QV: (id, value) => { visible = value; }
        };
        vm.runInNewContext(source.slice(source.indexOf('function askRdpCredentialsValidate('), source.indexOf('function askRdpCredentialsEx(')), context);
        context.askRdpCredentialsValidate();
        assert.equal(enabled, false);
        context.currentNode.rdp = 1;
        context.askRdpCredentialsValidate();
        assert.equal(visible, false);
        assert.equal(enabled, true);
        fields.d2mode.value = '2';
        context.askRdpCredentialsValidate();
        assert.equal(visible, true);
        assert.equal(enabled, false);
        fields.d2user.value = 'test-user';
        context.askRdpCredentialsValidate();
        assert.equal(enabled, true);
    });
}
