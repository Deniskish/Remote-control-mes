'use strict';

window.createDeviceReports = function (overview, el) {
    const labels = {
        system: ['Система', 'Имя | ОС | Архитектура | Версия ядра'],
        disks: ['Диски', 'Том | Размер | Свободно'],
        network: ['Сеть', 'Интерфейс | IP-адрес'],
        processes: ['Процессы', 'PID | Программа']
    };
    const results = {
        done: 'Готово', incomplete: 'Часть данных недоступна', refused: 'ПК недоступен или нет прав',
        busy: 'На ПК уже идёт проверка', denied: 'Нет подтверждения на ПК',
        timeout: 'Время проверки истекло', cancelled: 'Остановлено'
    };
    const panel = el('section', null, 'mes-js-device');
    panel.hidden = true;
    panel.innerHTML = '<div><h2>Диагностика ПК</h2>' +
        '<label for="mesJsTarget">Компьютер</label><div class="mes-js-target"><select id="mesJsTarget"></select></div>' +
        '<fieldset><legend>Проверки</legend></fieldset><p></p>' +
        '<div class="mes-js-target"><button type="button" class="selected" disabled>Запустить</button>' +
        '<button type="button" disabled>Остановить</button></div><div role="status"></div>' +
        '<pre tabindex="0" aria-label="Результат диагностики"></pre>' +
        '<details><summary>История сеанса</summary><ol reversed></ol></details></div>';
    overview.after(panel);
    const picker = panel.querySelector('select'), group = panel.querySelector('fieldset');
    const [run, stop] = panel.querySelectorAll('button'), hint = panel.querySelector('p');
    const status = panel.querySelector('[role=status]'), output = panel.querySelector('pre');
    const history = panel.querySelector('ol');
    let job, target = '';
    for (const [id, [title]] of Object.entries(labels)) {
        const label = el('label'), box = el('input');
        box.type = 'checkbox';
        box.value = id;
        box.checked = id === 'system';
        label.append(box, title);
        group.append(label);
    }
    function canRun(n) {
        if (!n || n.mtype !== 2 || !(n.conn & 1) || !n.agent) return false;
        const rights = GetNodeRights(n), required = 8 | 131072 | 1048576;
        return rights === 0xFFFFFFFF || ((rights & required) === required && !(rights & (256 | 512 | 4096 | 65536)));
    }
    const selected = () => Array.from(group.querySelectorAll('input:checked'), box => box.value);
    function controls() {
        const count = selected().length;
        hint.textContent = count > 1 ? 'Для нескольких проверок нужно подтверждение на самом ПК.' :
            'Агент только читает данные. Настройки ПК могут требовать подтверждения.';
        group.disabled = !!job;
        picker.disabled = !!job || picker.options.length < 2;
        run.disabled = !!job || !target || !count;
        stop.disabled = !job || !!job.stopping;
    }
    function refresh(id = picker.value) {
        const available = (nodes || []).filter(canRun);
        picker.replaceChildren(new Option('Выберите компьютер', ''));
        for (const n of available) {
            const os = n.osdesc || (isWindowsNode(n) ? 'Windows' : isMacNode(n) ? 'macOS' : '');
            picker.add(new Option([n.name, meshes[n.meshid]?.name, os, n._id.split('/').pop().slice(-6)].filter(Boolean).join(' · '), n._id));
        }
        // Не переносим задание на другой ПК, даже если его имя совпадает.
        const requested = job ? job.nodeid : id;
        picker.value = available.some(n => n._id === requested) ? requested : '';
        if (target !== picker.value) {
            if (job) finish('Связь с ПК потеряна');
            output.textContent = status.textContent = '';
            target = picker.value;
        }
        if (job && id && id !== job.nodeid) status.textContent = 'Сначала завершите проверку на выбранном ПК.';
        if (!target) status.textContent = available.length ? 'Выберите доступный ПК.' : 'Нет подключённых ПК с правами на диагностику.';
        controls();
    }
    function finish(text) {
        clearTimeout(job.timer);
        // Храним только последние статусы в DOM текущего сеанса, без содержимого отчётов.
        history.prepend(el('li', [job.time, job.label, job.checks.map(id => labels[id][0]).join(', '), text].join(' · ')));
        if (history.children.length > 20) history.lastChild.remove();
        job = null;
        status.textContent = text;
        controls();
    }
    function transmit(cancel) {
        const { nodeid, requestId, checks } = job;
        try {
            meshserver.send({ action: 'msg', type: 'fyreport', nodeid, requestId, ...(cancel ? { cancel: true } : { checks }) });
        } catch { finish('Не удалось отправить запрос'); }
    }
    picker.onchange = () => refresh();
    group.onchange = controls;
    run.onclick = () => {
        refresh();
        if (run.disabled) return;
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
        job = { nodeid: target, label: picker.selectedOptions[0].text, time: new Date().toLocaleTimeString(),
            requestId, checks: selected(), received: new Set() };
        job.timer = setTimeout(() => finish(job.stopping ? 'Остановка не подтверждена' : 'Нет ответа. Проверьте подключение и версию агента.'), 50000);
        output.textContent = '';
        status.textContent = 'Запрос отправлен…';
        controls();
        transmit(false);
    };
    stop.onclick = () => {
        if (!job || job.stopping) return;
        job.stopping = true;
        status.textContent = 'Ожидаем подтверждения остановки…';
        clearTimeout(job.timer);
        job.timer = setTimeout(() => finish('Остановка не подтверждена'), 5000);
        controls();
        transmit(true);
    };
    function message(msg) {
        if (!job || msg.action !== 'msg' || msg.type !== 'fyreport' || msg.nodeid !== job.nodeid ||
            msg.requestId !== job.requestId || typeof msg.status !== 'string') return;
        if (Object.prototype.hasOwnProperty.call(results, msg.status)) return finish(results[msg.status]);
        if (job.stopping) return;
        if (msg.status === 'waiting') status.textContent = 'Подтвердите проверку на выбранном ПК в течение 30 секунд.';
        if (!job.checks.includes(msg.check) || job.received.has(msg.check)) return;
        const [title, heading] = labels[msg.check];
        if (msg.status === 'running') status.textContent = 'Проверка «' + title + '»…';
        if (msg.status === 'result' || msg.status === 'unavailable') {
            job.received.add(msg.check);
            const value = msg.status === 'result' && typeof msg.output === 'string' ? heading + '\n' + msg.output.slice(0, 16000) : 'Данные недоступны';
            output.textContent += title + '\n' + value + '\n\n';
        }
    }
    function disconnect() {
        if (job) clearTimeout(job.timer);
        job = null;
        target = output.textContent = status.textContent = '';
        history.replaceChildren();
        picker.replaceChildren();
        controls();
    }
    return { panel, canRun, refresh, message, disconnect };
};
