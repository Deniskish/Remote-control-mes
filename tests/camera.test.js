'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Run the actual messenger handlers without opening a browser, device or socket.
const template = fs.readFileSync(path.join(__dirname, '../views/messenger.handlebars'), 'utf8');
function section(start, end) {
    const a = template.indexOf(start), b = template.indexOf(end, a);
    assert.ok(a >= 0 && b > a);
    return template.slice(a, b);
}
const handlers = [
    section('var cameraRequested =', 'if (args.key &&'),
    section('function processMessage(', '// File sharing button'),
    section('function camButtonClick(', '// This is the main start')
].join('\n');

function chat() {
    const sent = [], requests = [], listeners = {}, tabs = {};
    const track = { stopped: false, stop() { this.stopped = true; } };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    const noop = () => {};
    const Q = id => tabs[id] ||= { hidden: true, showModal() { this.open = true; },
        close() { this.open = false; this.onclose(); }, removeAttribute: noop };
    const document = { hasFocus: () => true, addEventListener(name, fn) { listeners[name] = fn; },
        createElement: () => ({ getContext: () => ({ drawImage: noop }), toDataURL: () => 'synthetic' }) };
    const ctx = {
        state: 2, args: { camera: 'test', id: 'meshmessenger/node//fixture/user//qa' },
        socket: { readyState: 1, bufferedAmount: 0 }, send: msg => sent.push(msg), sendws: msg => sent.push(msg),
        multiWebRtc: true, webrtcSessions: {}, localStream: null, document, window: document, self: document, top: document,
        Q, QV: noop, displayLocalVideo: noop, displayControl: noop, updateControls: noop,
        setInterval(fn) { ctx.tick = fn; return 1; }, clearInterval() { delete ctx.tick; },
        navigator: { mediaDevices: { getUserMedia(opts) { requests.push(opts); return Promise.resolve(stream); } } }
    };
    vm.runInNewContext(handlers, ctx);
    ctx.processMessage(JSON.stringify({ action: 'cameraInvite' }));
    return { ctx, sent, requests, listeners, track, Q };
}

test('camera request and decline do not open media or accept a WebRTC offer', () => {
    const { ctx, Q, sent, requests } = chat();
    assert.equal(Q('cameraInvite').open, true);
    ctx.processMessage(JSON.stringify({action:'webRtcSdp', id: 1}));
    ctx.camButtonClick();
    ctx.micButtonClick();
    ctx.acceptCamera({ isTrusted: false });
    Q('cameraInvite').close();
    ctx.acceptCamera({ isTrusted: true });
    assert.equal(requests.length, 0);
    assert.deepEqual(sent.map(x => x.action), ['cameraDeclined']);
});

test('preview needs separate consent to send video, and hiding the tab stops it', async () => {
    const { ctx, Q, sent, requests, listeners, track } = chat();
    ctx.acceptCamera({ isTrusted: true });
    await Promise.resolve();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].audio, false);
    assert.equal(requests[0].video, true);
    Object.assign(Q('localVideoCanvas'), { videoWidth: 160, videoHeight: 120 });
    ctx.sendPreview({ isTrusted: false });
    assert.equal(ctx.tick, undefined);
    assert.equal(sent.length, 0);
    ctx.sendPreview({ isTrusted: true });
    ctx.tick();
    assert.equal(sent[0].action, 'cameraFrame');
    ctx.document.hidden = true;
    listeners.visibilitychange();
    assert.equal(track.stopped, true);
    assert.equal(ctx.tick, undefined);
    assert.equal(ctx.localStream, null);
    assert.equal(sent.at(-1).action, 'videoStop');
});

test('late media permission after disconnect releases the track without a frame', async () => {
    const { ctx, track, sent } = chat();
    ctx.acceptCamera({ isTrusted: true });
    ctx.state = 0;
    ctx.hangUpButtonClick(1, true);
    await Promise.resolve();
    assert.equal(track.stopped, true);
    assert.equal(ctx.localStream, null);
    assert.equal(sent.length, 0);
});
