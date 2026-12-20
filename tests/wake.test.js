'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {wakeMacAddresses} = require('../common');

test('Wake-on-LAN deduplicates both agent interface formats and rejects invalid addresses', () => {
    const result = wakeMacAddresses({
        netif: { LAN: {mac:'00-aa-11-bb-22-cc'}, vpn:{mac:'00:00:00:00:00:00'} },
        netif2: { Ethernet: [{mac:'00:aa:11:bb:22:cc'}, {mac:'00:aa:11:bb:22:dd'}, {mac:'bad'}, null, {mac:'FFFFFFFFFFFF'}] }
    });
    assert.deepEqual(result, ['00AA11BB22CC','00AA11BB22DD']);
});

test('the agent emits three valid magic packets per MAC on a mocked network', () => {
    const source = fs.readFileSync(path.join(__dirname, '../agents/meshcore.js'), 'utf8');
    const functions = source.slice(source.indexOf('function sendWakeOnLanEx_interval'), source.indexOf('function server_promise_default'));
    const packets = [], agent = {}, mockSocket = {
        bind() {}, setBroadcast() {}, setMulticastInterface() {}, setMulticastTTL() {},
        send(data, port, address) { packets.push({data, port, address}); }
    };
    const modules = {
        MeshAgent:agent,
        os:{networkInterfaces:()=>({lan:[{family:'IPv4',address:'192.0.2.1',mac:'02:01:02:03:04:05'}]})},
        dgram:{createSocket:()=>mockSocket}
    };
    const context = {Buffer, require:id=>modules[id], setInterval:()=>({}), clearInterval(){}};
    vm.runInNewContext(functions, context);
    const macs = ['00AA11BB22CC'];
    for (let i=0;i<3;i++) context.sendWakeOnLanEx(macs);
    for (let i=0;i<4;i++) context.sendWakeOnLanEx_interval();
    assert.equal(packets.length, 3);
    assert.deepEqual(macs, ['00AA11BB22CC']);
    for (const packet of packets) {
        assert.equal(packet.port, 7);
        assert.equal(packet.address, '255.255.255.255');
        assert.equal(packet.data.toString('hex'), 'ff'.repeat(6) + '00aa11bb22cc'.repeat(16));
    }
});
