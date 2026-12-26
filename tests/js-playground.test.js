'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Моделируем загрузку файлов Worker. Пользовательский текст передаётся только в QuickJS.
function createWorker() {
    const scope = vm.createContext({ TextDecoder, TextEncoder, console, performance, setTimeout, clearTimeout, atob, URL });
    scope.self = scope;
    scope.importScripts = name => {
        const file = path.join(__dirname, '../public/scripts', name);
        vm.runInContext(fs.readFileSync(file, 'utf8'), scope, { filename: file });
    };
    scope.importScripts('js-playground-worker.js');
    return async data => {
        let response;
        scope.postMessage = result => { response = result; };
        await scope.onmessage({ data });
        return response;
    };
}

test('editor prints logs, WScript.Echo and the last expression', async () => {
    const run = createWorker();
    const result = await run('console.log("Код"); WScript.Echo(7); 6 * 7');
    assert.equal(result.error, undefined);
    assert.equal(result.output, 'Код\n7\n42');
    assert.equal((await run('const x = [1,2]; x.map(n => n * 2)')).output, '[2,4]');
});

test('each run has a fresh context without the console session, OS or network', async () => {
    const run = createWorker();
    await run('globalThis.previous = true;');
    const result = await run('console.log(typeof previous, typeof document, typeof fetch, typeof meshserver, typeof process, typeof require, typeof ActiveXObject, typeof postMessage)');
    assert.equal(result.output.trim(), Array(8).fill('undefined').join(' '));
});

test('syntax errors, excessive output and infinite loops are bounded', async () => {
    const run = createWorker();
    assert.match((await run('const =')).error, /SyntaxError/);
    const result = await run('console.log("x".repeat(20000))');
    assert.equal(result.truncated, true);
    assert.equal(result.output.length, 16000);
    assert.match((await run('while (true) {}')).error, /Превышено время/);
    assert.equal((await run('1+1')).output, '2');
});
