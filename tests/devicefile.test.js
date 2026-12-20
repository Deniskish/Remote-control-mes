'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const { WebSocket, WebSocketServer } = require('ws');
const { CreateMeshDeviceFile } = require('../meshdevicefile');

// Use an HTTP client and a loopback WebSocket in place of a remote agent.
async function fixture(t) {
    const app = express(), server = http.createServer(app);
    const wss = new WebSocketServer({ server });
    const domain = { id: '' }, user = { _id: 'user//test', name: 'test' };
    const source = Buffer.alloc(512 * 1024 + 17);
    for (let i = 0; i < source.length; i++) source[i] = i % 251;
    let id = 0;
    const attempts = {};
    const parent = {
        users: { [user._id]:user },
        parent: { debug() {}, encodeCookie: () => 'test', decodeCookie: () => ({ruserid:user._id}) },
        GetNodeRights: () => 8, meshes: { group: {} }, wsrelays: {}, relaySessionCount: 0,
        wsagents: { 'node//test': { dbMeshKey: 'group', dbNodeKey: 'node//test', send(data) {
            const url = new URL(JSON.parse(data).value.slice(1), base);
            url.protocol = 'ws:';
            const ws = new WebSocket(url);
            let name;
            ws.on('message', data => {
                if (data.toString() === 'c') return;
                if (data.toString() !== '10') { name = JSON.parse(data).file; return; }
                if (name === 'invalid') return ws.send('{');
                if (name === 'denied') return ws.send(JSON.stringify({op:'cancel'}));
                attempts[name] = (attempts[name] || 0) + 1;
                const mtime = name === 'old' ? undefined : name === 'changed' ? attempts[name] : 123;
                ws.send(JSON.stringify({op:'ok',size:name === 'empty' ? 0 : source.length,mtime}));
                if (name === 'empty') return;
                for (let start = 0; start < source.length; start += 32768) {
                    ws.send(source.subarray(start, start + 32768));
                    if (name === 'interrupt' || (['changed','retry'].includes(name) && attempts[name] === 1)) { ws.close(); return; }
                }
            });
        } } }
    };
    wss.on('connection', (ws, req) => {
        req.query = Object.fromEntries(new URL(req.url, base).searchParams);
        CreateMeshDeviceFile(parent, ws, null, req, domain);
    });
    app.get('/:file', (req, res) => {
        req.query.id = String(++id);
        req.query.f = req.params.file;
        CreateMeshDeviceFile(parent, null, res, req, domain, user, 'group', 'node//test');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    t.after(() => {
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close();
        server.closeAllConnections();
        assert.equal(parent.relaySessionCount, 0);
    });
    return { source, attempts, get: (name, headers) => fetch(base + '/' + name, { headers, signal: AbortSignal.timeout(5000) }) };
}

test('one automatic retry preserves bytes and refuses to splice a changed file', async t => {
    const { source, attempts, get } = await fixture(t);
    const res = await get('retry');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), source);
    assert.equal(attempts.retry, 2);
    await assert.rejects(async () => (await get('changed')).arrayBuffer());
    assert.equal(attempts.changed, 2);
});

test('device downloads stream complete content and detect interrupted transfers', async t => {
    const { source, get } = await fixture(t);
    const res = await get('normal');
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), source);
    await assert.rejects(async () => (await get('interrupt')).arrayBuffer());
    const partial = await get('normal', { range: 'bytes=32768-', 'if-range': res.headers.get('etag') });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 32768-524304/524305');
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), source.subarray(32768));
});

test('range boundaries, stale validators and older agents', async t => {
    const { source, get } = await fixture(t);
    for (const [range,expected] of [['bytes=-3',source.subarray(-3)], ['bytes=6-17',source.subarray(6,18)]]) {
        const res = await get('normal', { range });
        assert.equal(res.status, 206);
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), expected);
    }
    assert.equal((await get('normal', { range:'bytes=524305-' })).status, 416);
    for (const name of ['old','normal']) {
        const res = await get(name, { range:'bytes=12-', 'if-range':'"outdated"' });
        assert.equal(res.status, 200);
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), source);
    }
});

test('zero-byte file, cancellation and malformed control frame', async t => {
    const { get } = await fixture(t);
    assert.equal((await (await get('empty')).arrayBuffer()).byteLength, 0);
    assert.equal((await get('denied')).status, 403);
    assert.equal((await get('invalid')).status, 502);
});
