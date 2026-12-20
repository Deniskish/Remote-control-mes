'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
const path = require('node:path');

// MeshAgent uses its own JS runtime and zip-writer. Exercise the actual job
// handlers with controllable stream events, without loading the agent.
function archiveRuntime() {
    const source = fs.readFileSync(path.join(__dirname, '../agents/meshcore.js'), 'utf8');
    const start = source.indexOf('var activeArchives =');
    const end = source.indexOf('function onTunnelData', start);
    assert.ok(start >= 0 && end > start);
    const out = new EventEmitter(), writer = new EventEmitter();
    const deleted = [];
    writer.pipe = dest => assert.equal(dest, out);
    writer.cancel = () => out.emit('close');
    const context = {
        fs: { createWriteStream: () => out, unlinkSync: name => deleted.push(name) },
        require: name => name === 'events' ? {moderated: cb => cb} : {write: () => writer},
        Buffer
    };
    vm.runInNewContext(source.slice(start, end), context);
    const client = userid => ({httprequest:{userid}, messages:[], write(frame) {this.messages.push(JSON.parse(frame));}});
    const owner = client('owner');
    context.startArchive(owner, { path:'folder', output:'result.zip' }, ['folder/in.txt']);
    return { context, client, owner, out, writer, deleted };
}

test('ZIP survives disconnection and progress returns only to the same user and folder', () => {
    const {context, client, owner, out, writer} = archiveRuntime();
    context.detachArchive(owner);
    writer.emit('progress', 'in.txt', 50);
    const other = client('other'), next = client('owner');
    context.attachArchive(other, 'folder');
    context.attachArchive(next, 'elsewhere');
    assert.equal(other.messages.length + next.messages.length, 0);
    context.attachArchive(next, 'folder');
    assert.equal(next.messages[0].progress, 50);
    out.emit('close');
    assert.equal(next.messages.at(-1).action, 'refresh');
    assert.equal(context.activeArchives.length, 0);
    assert.equal(owner.messages.length, 1);
});

test('ZIP handles a broken notification socket and releases a detached writer', () => {
    const {context, owner, out, writer, deleted} = archiveRuntime();
    owner.write = () => { throw Error('socket closed'); };
    writer.emit('progress', 'in.txt', 30);
    assert.equal(context.activeArchives[0].client, null);
    out.emit('close');
    assert.equal(context.activeArchives.length, 0);
    assert.deepEqual(deleted, []);
});

test('ZIP cancellation and write errors clean up exactly once', () => {
    const cancelled = archiveRuntime();
    cancelled.owner.archiveJob.cancelled = true;
    cancelled.writer.cancel();
    cancelled.out.emit('close');
    assert.deepEqual(cancelled.deleted, ['folder/result.zip']);
    const {context,owner,out} = archiveRuntime();
    out.emit('error', Error('full'));
    out.emit('close');
    assert.equal(owner.messages.filter(m=>m.msg === 'ziperror').length,1);
    assert.equal(context.activeArchives.length,0);
});
