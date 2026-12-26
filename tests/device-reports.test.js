'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const reports = require('../agents/modules_meshcore/fy-reports');
const rights = 8 | 131072 | 1048576;
const base = { requestId: '0123456789abcdef'.repeat(2), sessionid: 'user//test/1', rights, checks: ['system'] };

test('only explicit checks reach the agent, without client-provided authority', () => {
    const req = { ...base, nodeid: 'node//01', consent: 0, code: 'ignored', flags: {}, value: 'ignored' };
    const clean = reports.request(req);
    assert.deepEqual(clean, { action: 'msg', type: 'fyreport', nodeid: req.nodeid, requestId: req.requestId, checks: ['system'] });
    for (const patch of [{ checks: ['system', 'system'] }, { checks: ['toString'] }, { checks: ['other'] },
        { checks: [] }, { checks: 'network' }, { checks: [null] }, { cancel: true }, { cancel: 1 },
        { requestId: 'other' }, { nodeid: 'mesh//01' }, { nodeid: 'node//01/02' }]) {
        assert.equal(reports.request({ ...req, ...patch }), null);
    }
    assert.equal(reports.request({ ...req, checks: undefined, cancel: true }).cancel, true);
});

test('read-only, limited and incomplete rights do not grant diagnostics', () => {
    for (const mask of [0, 8, 131072, 1048576, 8 | 131072, 1048576 | 8, '4294967295',
        ...[256, 512, 4096, 65536].map(flag => flag | rights)]) assert.equal(reports.canRun(mask), false);
    assert.equal(reports.canRun(rights), true);
    assert.equal(reports.canRun(0xffffffff), true);
});

function fixture(options = {}) {
    const messages = [], reads = [];
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    const handle = reports.createRunner({
        platform: 'win32',
        read(name, done) { reads.push(name); done({ hostname: 'work', arch: 'x64' }); },
        send(msg) {
            messages.push(msg);
            if (['done', 'incomplete', 'cancelled', 'timeout', 'denied'].includes(msg.status)) finish(msg.status);
        },
        ...options
    });
    return { handle, messages, reads, finished };
}

test('agent rechecks session, permissions, IDs and consent before reading', async () => {
    const f = fixture();
    for (const patch of [{ sessionid: '' }, { rights: 8 }, { checks: ['other'] }]) f.handle({ ...base, ...patch });
    assert.deepEqual(f.messages, []);
    f.handle({ ...base, consent: 1 });
    assert.equal(await f.finished, 'denied');
    assert.deepEqual(f.reads, []);
    const refused = fixture({ confirm: () => Promise.reject(new Error('no')) });
    refused.handle({ ...base, checks: ['disks', 'network'] });
    assert.equal(await refused.finished, 'denied');
    assert.deepEqual(refused.reads, []);
});

test('multiple checks wait for approval and return only selected fields to one session', async () => {
    const values = {
        system: { hostname: 'work', arch: 'x64', release: '10' },
        disks: [{ name: 'C:', size: 1024, free: 0, recoveryPassword: 'private' }],
        processes: { 23: { cmd: '"C:\\Program Files\\app.exe" private', user: 'private' } },
        network: { lan: [{ address: '127.0.0.1', mac: 'private' }] }
    };
    let approve;
    const f = fixture({
        confirm: () => new Promise(resolve => { approve = resolve; }),
        read(name, cb) { cb(values[name]); cb(null); }
    });
    f.handle({ ...base, checks: Object.keys(values) });
    assert.deepEqual(f.messages.map(m => m.status), ['waiting']);
    approve();
    assert.equal(await f.finished, 'done');
    assert.deepEqual(f.messages.filter(m => m.status === 'result').map(m => m.output),
        ['work | win32 | x64 | 10', 'C: | 1024 B | 0 B', '23 | app.exe', 'lan | 127.0.0.1']);
    assert.ok(f.messages.every(m => m.sessionid === base.sessionid && m.requestId === base.requestId));
    assert.ok(!JSON.stringify(f.messages).includes('private'));
});

test('cancel is session-bound and drops late data even after the next job starts', async () => {
    const pending = [];
    const f = fixture({ read: (name, cb) => pending.push(cb) });
    const cancel = { ...base, checks: undefined, cancel: true };
    f.handle(base);
    f.handle({ ...cancel, sessionid: 'user//test/2' });
    f.handle({ ...cancel, requestId: '0'.repeat(32) });
    f.handle({ ...base, requestId: '1'.repeat(32) });
    assert.deepEqual(f.messages.map(m => m.status), ['running', 'busy']);
    f.handle(cancel);
    assert.equal(await f.finished, 'cancelled');
    f.handle({ ...base, requestId: '2'.repeat(32) });
    pending[0]({ hostname: 'old' });
    assert.equal(f.messages.at(-1).status, 'running');
    f.handle({ ...cancel, requestId: '2'.repeat(32) });
});

test('read failure does not prevent subsequent checks on Unix', async () => {
    for (const platform of ['darwin', 'linux']) {
        const f = fixture({ platform, confirm: () => Promise.resolve(),
            read(name, cb) {
                if (name === 'network') throw new Error('private');
                cb([{ mount_point: '/', size: '32', available: '16' }]);
            }
        });
        f.handle({ ...base, checks: ['network', 'disks'] });
        assert.equal(await f.finished, 'incomplete');
        assert.equal(f.messages.find(m => m.status === 'result').output,
            platform === 'linux' ? '/ | 32 KiB | 16 KiB' : '/ | 32 | 16');
        assert.equal(f.messages.find(m => m.status === 'unavailable').check, 'network');
    }
});

test('disconnect invalidates approval even if the dialog resolves after reconnect', async () => {
    let approve;
    const f = fixture({ confirm: () => new Promise(resolve => { approve = resolve; }) });
    f.handle({ ...base, consent: 1 });
    f.handle.disconnect();
    approve();
    await Promise.resolve();
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.messages.map(m => m.status), ['waiting']);
    f.handle(base);
    assert.equal(await f.finished, 'done');
});
