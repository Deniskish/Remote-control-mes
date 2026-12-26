'use strict';

// Отдельный Worker на каждый запуск. Код пользователя исполняет только QuickJS.
// В контекст не передаём API браузера, ссылку на панель или соединение с агентом.
importScripts('quickjs-0.32.0.min.js');

self.onmessage = async function ({ data: source }) {
    let output = '', timedOut = false;
    const limit = 16000;
    try {
        const engine = await self.createQuickJS();
        const vm = engine.newContext();
        try {
            vm.runtime.setMemoryLimit(16 * 1024 * 1024);
            vm.runtime.setMaxStackSize(512 * 1024);
            const deadline = performance.now() + 2000;
            vm.runtime.setInterruptHandler(() => {
                timedOut = performance.now() > deadline;
                return timedOut;
            });
            // Единственный канал из гостевого кода — ограниченный текстовый вывод.
            const print = vm.newFunction('print', line => {
                if (output.length < limit && vm.typeof(line) === 'string') output += vm.getString(line).slice(0, limit - output.length) + '\n';
            });
            vm.setProp(vm.global, 'print', print);
            print.dispose();
            const init = vm.evalCode(`
                (() => {
                    function format(value) {
                        if (typeof value === 'string') return value;
                        try { return JSON.stringify(value) ?? String(value); }
                        catch { return String(value); }
                    }
                    const log = (...args) => print(args.map(format).join(' ').slice(0, 16000));
                    // Единственный совместимый с Windows Script Host метод выводит текст.
                    globalThis.WScript = { Echo: log };
                    globalThis.console = { log, info: log, warn: log, error: log };
                })();
            `);
            vm.unwrapResult(init).dispose();
            const result = vm.evalCode(source, 'script.js', { type: 'global' });
            if (result.error) {
                try {
                    const err = vm.dump(result.error);
                    throw new Error(timedOut ? 'Превышено время выполнения (2 с).' :
                        (err?.message ? [err.name, err.message].filter(Boolean).join(': ') : String(err)));
                } finally { result.error.dispose(); }
            }
            try {
                if (vm.typeof(result.value) !== 'undefined' && output.length < limit) {
                    const value = vm.dump(result.value);
                    output += (typeof value === 'object' ? JSON.stringify(value) : String(value)) ?? '';
                }
            } finally { result.value.dispose(); }
        } finally { vm.dispose(); }
        self.postMessage({ output: output.slice(0, limit), truncated: output.length > limit });
    } catch (error) {
        self.postMessage({ output: output.slice(0, limit), error: String(error.message || error).slice(0, 1500) });
    }
};
