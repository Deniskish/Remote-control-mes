'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDeviceLocations, lookup } = require('../device-location.js');

test('only public addresses reach the local reader, including mapped IPv4', () => {
    const seen = [];
    const reader = { get(ip) {
        seen.push(ip);
        return { location: { latitude: 0, longitude: -10.5 } };
    } };
    for (const ip of [undefined, '', 'not-an-ip', '127.0.0.1', '10.0.0.1', '172.16.0.2', '192.168.3.4',
        '100.64.1.1', '169.254.1.2', '::1', '::ffff:192.168.1.1', 'fc00::1', 'fe80::1']) {
        assert.equal(lookup(reader, ip), undefined);
    }
    assert.equal(lookup(reader, '::ffff:81.2.69.160'), '0,-10.5');
    assert.equal(lookup(reader, '2001:218::'), '0,-10.5');
    assert.deepEqual(seen, ['81.2.69.160', '2001:218::']);
});

test('missing or malformed data never produces a marker', () => {
    for (const location of [null, {}, { latitude: null, longitude: 0 },
        { latitude: 91, longitude: 1 }, { latitude: 0, longitude: -181 }]) {
        assert.equal(lookup({ get: () => ({ location }) }, '81.2.69.160'), undefined);
    }
    assert.equal(lookup({ get() { throw new Error('bad record'); } }, '81.2.69.160'), undefined);
});

test('local lookup is opt-in per domain and manual markers survive a missing or invalid database', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fy-map-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const warn = t.mock.method(console, 'warn', () => {});
    const domain = { geolocation: true, localgeoip: true };
    const off = { geolocation: true };
    const node = Object.freeze({ agent: { id: 4 }, conn: 0, ip: '81.2.69.160', iploc: '1,2', userloc: '3,4' });
    assert.equal(createDeviceLocations({ domain }, dir, false).status(domain), 'off');
    const disabled = createDeviceLocations({ off }, dir, true);
    assert.equal(disabled.status(off), 'off');
    assert.equal(warn.mock.callCount(), 0);
    for (const corrupt of [false, true]) {
        if (corrupt) fs.writeFileSync(path.join(dir, 'geoip-city.mmdb'), 'invalid');
        const maps = createDeviceLocations({ domain, off }, dir, true);
        assert.equal(maps.status(domain), 'missing');
        assert.equal(maps.status({ localgeoip: true }), 'off');
        assert.equal(maps.forConsole(off, node), node);
        const result = maps.forConsole(domain, node);
        assert.equal(result.userloc, '3,4');
        assert.equal(result.iploc, undefined);
        assert.equal(result.localiploc, undefined);
    }
    assert.equal(warn.mock.callCount(), 2);
});
