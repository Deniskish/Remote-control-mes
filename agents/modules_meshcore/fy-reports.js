'use strict';

// Общий протокол Node.js и MeshAgent. На ПК работает Duktape, поэтому здесь ES5.
// Разрешены только идентификаторы проверок. Текста команд, путей и аргументов нет.
var checks = ['system', 'disks', 'network', 'processes'];
function canRun(rights) {
    var required = 8 | 131072 | 1048576; // Управление, команды и сведения об устройстве.
    return typeof rights === 'number' && (rights === 0xFFFFFFFF ||
        ((rights & required) === required && !(rights & (256 | 512 | 4096 | 65536))));
}
function valid(data) {
    if (typeof data.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(data.requestId)) return false;
    if (data.cancel === true) return data.checks === undefined;
    var list = data.checks;
    if (data.cancel !== undefined || !Array.isArray(list) || !list.length || list.length > checks.length) return false;
    for (var i = 0; i < list.length; i++) {
        if (checks.indexOf(list[i]) < 0 || list.indexOf(list[i]) !== i) return false;
    }
    return true;
}
function request(data) {
    if (!valid(data) || typeof data.nodeid !== 'string' || !/^node\/[^/]*\/[^/]+$/.test(data.nodeid)) return null;
    // Все служебные поля, в том числе sessionid, права и согласие, задаёт сервер.
    var msg = { action: 'msg', type: 'fyreport', nodeid: data.nodeid, requestId: data.requestId };
    if (data.cancel) msg.cancel = true;
    else msg.checks = data.checks.slice();
    return msg;
}

// Никогда не сериализуем исходный объект оборудования или аргументы процессов.
function field(value) {
    return value == null ? '-' : String(value).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100);
}
function format(name, raw, platform) {
    if (!raw) return null;
    var lines = [], keys = Object.keys(raw), i, j, item, key;
    if (name === 'system') {
        return [field(raw.hostname), field(platform), field(raw.arch), field(raw.release)].join(' | ');
    }
    for (i = 0; i < keys.length && lines.length < 200; i++) {
        key = keys[i];
        item = raw[key];
        if (!item) continue;
        if (name === 'network') {
            for (j = 0; j < item.length && lines.length < 200; j++) {
                if (item[j].address) lines.push(field(key) + ' | ' + field(item[j].address));
            }
        } else if (name === 'disks') {
            var win = platform === 'win32', unit = win ? ' B' : (platform === 'linux' ? ' KiB' : '');
            if (!win && item.type === 'overlay') continue;
            lines.push(field(win ? item.name : item.mount_point) + ' | ' + field(item.size) + unit +
                ' | ' + field(win ? item.free : item.available) + unit);
        } else if (name === 'processes' && /^\d+$/.test(key) && typeof item.cmd === 'string') {
            // Некоторые версии агента возвращают полную командную строку.
            var exe = item.cmd.match(/^(?:"([^"]+)"|(\S+))/);
            if (exe) lines.push(field(key) + ' | ' + field((exe[1] || exe[2]).split(/[\\/]/).pop()));
        }
    }
    if (!lines.length) return null;
    if (lines.length === 200) lines.push('...');
    return lines.join('\n').slice(0, 16000);
}

function createRunner(api) {
    var active;
    function handle(data) {
        if (!valid(data) || !canRun(data.rights) || !data.sessionid) return;
        function send(status, check, output) {
            api.send({ action: 'msg', type: 'fyreport', sessionid: data.sessionid,
                requestId: data.requestId, status: status, check: check, output: output });
        }
        if (data.cancel) {
            if (active && active.id === data.requestId && active.session === data.sessionid) active.finish('cancelled');
            return;
        }
        if (active) return send('busy');
        var job = active = { id: data.requestId, session: data.sessionid, finish: finish };
        var index = 0, failed = false;
        job.timer = setTimeout(function () { finish('timeout'); }, 45000);
        function finish(status) {
            if (active !== job) return;
            active = null;
            clearTimeout(job.timer);
            if (job.next != null) clearTimeout(job.next);
            try { if (job.prompt && job.prompt.close) job.prompt.close(); } catch (ignore) {}
            if (status) send(status);
        }
        function next() {
            if (active !== job) return;
            if (index === data.checks.length) return finish(failed ? 'incomplete' : 'done');
            var name = data.checks[index++], returned = false;
            send('running', name);
            function complete(raw) {
                // Системный вызов уже мог начаться. После отмены отбрасываем его результат.
                if (active !== job || returned) return;
                returned = true;
                var text;
                try { text = format(name, raw, api.platform); } catch (ignore) {}
                if (!text) failed = true;
                send(text ? 'result' : 'unavailable', name, text);
                job.next = setTimeout(next, 0);
            }
            try { api.read(name, complete); } catch (err) { complete(null); }
        }
        if (data.checks.length === 1 && !data.consent) return next();
        send('waiting');
        try {
            job.prompt = api.confirm(data.checks);
            job.prompt.then(function () { job.prompt = null; next(); }, function () { finish('denied'); });
        } catch (err) { finish('denied'); }
    }
    // При разрыве соединения нельзя продолжать по старому подтверждению.
    handle.disconnect = function () { if (active) active.finish(null); };
    return handle;
}

module.exports = { canRun: canRun, request: request, createRunner: createRunner };
