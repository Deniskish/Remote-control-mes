'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { createMacOSInstaller } = require('../macosinstaller');

test('macOS LaunchAgent can traverse the packaged working directory under umask 077', {
    skip: process.platform !== 'darwin'
}, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'macos-installer-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const pkg = path.join(dir, 'test.pkg');
    const oldMask = process.umask(0o077);
    try {
        const installer = await createMacOSInstaller({
            agentPath: __filename, meshSettings: 'test', meshName: 'Test',
            companyName: 'Test Company', serviceName: 'testservice',
            executableName: 'testagent', displayName: 'Test Agent'
        });
        await fs.writeFile(pkg, installer.pkg);
    } finally {
        process.umask(oldMask);
    }

    // Expand only. Never install a service on the test host.
    await execFile('pkgutil', ['--expand-full', pkg, path.join(dir, 'expanded')]);
    const component = path.join(dir, 'expanded', 'internal.pkg');
    const payload = path.join(component, 'Payload');
    const plist = path.join(payload, 'Library/LaunchAgents/testservice-launchagent.plist');
    const { stdout } = await execFile('plutil', ['-convert', 'json', '-o', '-', plist]);
    const agent = JSON.parse(stdout);
    const mode = async (name) => (await fs.stat(path.join(payload, name))).mode & 0o777;
    assert.equal(agent.ProgramArguments[1], '-kvmagent');
    for (let p = path.normalize(agent.WorkingDirectory); p !== '/'; p = path.dirname(p)) {
        assert.equal((await mode(p)) & 0o011, 0o011, p);
    }
    assert.equal(await mode(agent.ProgramArguments[0]), 0o755);
    assert.equal(await mode(agent.ProgramArguments[0] + '.msh'), 0o600);
    await execFile('/bin/bash', ['-n', path.join(component, 'Scripts/postinstall')]);
});
