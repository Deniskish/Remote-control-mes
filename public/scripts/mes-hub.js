'use strict';

// Each workspace owns its normal authenticated console. Switching tabs only
// hides the frame. Never recreate, move or reload a connected frame.
(function () {
    if (self !== top) return;
    // Метка MES зависит от профиля сервера. Сами вкладки доступны в обоих режимах.
    const mesMode = document.currentScript.dataset.mes === 'true';
    const geoIP = document.currentScript.dataset.geoip;
    const tabs = new Map(), pendingWake = new Map(), invitations = new Map();
    const labels = { 10: 'Сведения', 11: 'Экран', 12: 'Терминал', 13: 'Файлы', 9: 'PowerShell', 6: 'PowerShell админа' };
    let activeTab, refreshTimer, wakeId = 0, zoom = 1;
    const el = (tag, text, cls) => {
        const item = document.createElement(tag);
        if (text != null) item.textContent = text;
        if (cls) item.className = cls;
        return item;
    };
    function button(label, fn, cls) {
        const b = el('button', label, cls);
        b.type = 'button';
        b.onclick = fn;
        return b;
    }
    const hub = el('dialog');
    hub.id = 'mesHub';
    hub.setAttribute('aria-label', 'Центр управления компьютерами');
    hub.innerHTML = '<header><b></b><button type="button" class="mes-list">Все ПК</button><button type="button" class="mes-map">Карта</button><div class="mes-tabs"></div><button type="button" class="mes-hide">Свернуть</button></header>' +
        '<section class="mes-overview"><div class="mes-toolbar"><input type="search" aria-label="Поиск по устройствам" placeholder="Имя или группа"><label><input type="checkbox"> В сети</label><span></span></div>' +
        '<div class="mes-earth" hidden><div class="mes-mapbar"><button type="button" aria-label="Уменьшить карту">−</button><button type="button" aria-label="Увеличить карту">+</button><button type="button" class="mes-fit">Весь мир</button><small role="status"></small></div><div class="mes-scroll"><div class="mes-world"></div></div></div>' +
        '<div class="mes-rows"></div></section><div class="mes-notice" role="status"></div>';
    const find = (selector) => hub.querySelector(selector);
    find('header b').textContent = mesMode ? 'MES' : 'Устройства';
    const overview = find('section'), rows = find('.mes-rows'), bar = find('.mes-tabs');
    const earth = find('.mes-earth'), world = find('.mes-world'), scroll = find('.mes-scroll');
    const search = find('input'), online = find('[type=checkbox]');
    function notice(msg) { find('.mes-notice').textContent = msg; }
    const reports = window.createDeviceReports?.(overview, el);
    // Черновик живёт только в панели. Переключение ПК и события агента его не запускают.
    function setupPlayground() {
        const panel = el('section', null, 'mes-playground');
        panel.hidden = true;
        panel.innerHTML = '<div class="mes-toolbar"><strong>JavaScript</strong>' +
            '<small>Код работает в браузере без доступа к сети и устройствам</small>' +
            '<input type="file" accept=".js" hidden><button type="button" class="mes-js-open">Открыть .js</button>' +
            '<button type="button" class="mes-js-save">Скачать .js</button>' +
            '<button type="button" class="selected mes-js-run">Запустить</button>' +
            '<button type="button" class="mes-js-stop" disabled>Остановить</button></div>' +
            '<div class="mes-js-panes"><div><label for="mesJsSource">Код</label>' +
            '<textarea id="mesJsSource" maxlength="65536" spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off"></textarea></div>' +
            '<div><strong>Результат</strong><pre tabindex="0" aria-label="Результат"></pre></div></div>' +
            '<footer><small role="status">Введите код и нажмите ⌘ Enter или Ctrl Enter</small>' +
            '<small>QuickJS · 2 с · 16 МиБ</small></footer>';
        overview.after(panel);
        const source = panel.querySelector('textarea'), output = panel.querySelector('pre');
        const status = panel.querySelector('[role=status]');
        const run = panel.querySelector('.mes-js-run'), stop = panel.querySelector('.mes-js-stop');
        source.value = 'const numbers = [2, 4, 6];\nconsole.log(numbers.map(x => x * x));';
        const fileInput = panel.querySelector('input[type=file]');
        let saved = source.value, filename = 'script.js';
        panel.querySelector('.mes-js-open').onclick = () => fileInput.click();
        fileInput.onchange = async () => {
            const file = fileInput.files[0];
            fileInput.value = '';
            if (!file) return;
            if (!/\.js$/i.test(file.name) || file.size > 4 * source.maxLength) {
                status.textContent = 'Выберите файл .js до 65 536 символов.';
                return;
            }
            try {
                const code = await file.text();
                if (code.length > source.maxLength) {
                    status.textContent = 'Допустимо до 65 536 символов.';
                    return;
                }
                if (panel.hidden || !hub.open || (source.value !== saved && !confirm('Заменить текущий код содержимым файла?'))) return;
                // Открытие файла только меняет текст. Запуск всегда требует отдельного действия.
                cancel();
                source.value = code;
                saved = source.value;
                filename = file.name;
                output.textContent = '';
                run.disabled = !source.value.trim();
                status.textContent = 'Открыт ' + filename;
                source.focus();
            } catch { status.textContent = 'Не удалось прочитать файл.'; }
        };
        panel.querySelector('.mes-js-save').onclick = () => {
            const link = el('a');
            link.download = filename;
            link.href = URL.createObjectURL(new Blob([source.value], { type: 'text/javascript;charset=utf-8' }));
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 0);
        };
        const tab = button('Скрипты', () => select('js'));
        const modes = el('div', null, 'mes-js-modes');
        const remote = button('На удалённом ПК', () => select('js'));
        const local = button('Проверить в браузере', () => select('js-test'));
        modes.hidden = true;
        modes.append(remote, local);
        overview.after(modes);
        bar.before(tab);
        let worker, timer;
        function finish(message) {
            clearTimeout(timer);
            worker?.terminate();
            worker = null;
            status.textContent = message;
            source.readOnly = false;
            stop.disabled = true;
            run.disabled = !source.value.trim();
        }
        function start() {
            if (worker || !source.value.trim()) return;
            output.textContent = '';
            run.disabled = true;
            source.readOnly = true;
            stop.disabled = false;
            status.textContent = 'Выполняется…';
            try {
                const current = new Worker('scripts/js-playground-worker.js');
                worker = current;
                // Внешний таймер также ограничивает загрузку движка и обработку вывода.
                timer = setTimeout(() => finish('Остановлено по тайм-ауту.'), 10000);
                current.onmessage = ({ data }) => {
                    if (worker !== current) return;
                    output.textContent = [data.output.trimEnd(), data.error].filter(Boolean).join('\n') || 'Нет вывода';
                    finish(data.error ? 'Ошибка выполнения' : data.truncated ? 'Вывод сокращён' : 'Готово');
                };
                current.onerror = () => {
                    if (worker === current) finish('Ошибка запуска QuickJS. Обновите страницу и повторите попытку.');
                };
                current.postMessage(source.value);
            } catch { finish('Браузер заблокировал запуск редактора.'); }
        }
        function cancel() { if (worker) finish('Остановлено'); }
        run.onclick = start;
        stop.onclick = cancel;
        source.oninput = () => { run.disabled = !!worker || !source.value.trim(); };
        source.onkeydown = e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (!e.repeat) start();
            }
        };
        hub.addEventListener('close', cancel);
        return function (key, nodeid) {
            const visible = key === 'js' || key === 'js-test';
            tab.classList.toggle('selected', visible);
            modes.hidden = !visible;
            reports.panel.hidden = key !== 'js';
            panel.hidden = key !== 'js-test';
            remote.classList.toggle('selected', !reports.panel.hidden);
            local.classList.toggle('selected', !panel.hidden);
            if (key === 'js') reports.refresh(nodeid);
            if (panel.hidden) cancel();
            else source.focus();
        };
    }
    const showPlayground = reports ? setupPlayground() : () => {};
    function select(key, nodeid) {
        activeTab = key;
        overview.hidden = tabs.has(key) || key === 'js' || key === 'js-test';
        showPlayground(key, nodeid);
        earth.hidden = key !== 'map';
        find('.mes-list').classList.toggle('selected', key === 'list');
        find('.mes-map').classList.toggle('selected', key === 'map');
        for (const [id, tab] of tabs) {
            tab.frame.hidden = id !== key;
            tab.button.classList.toggle('selected', id === key);
            if (id === key) {
                tab.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                tab.frame.focus();
                try { tab.frame.contentWindow.dispatchEvent(new Event('resize')); } catch (e) { }
            }
        }
        notice('');
        if (!overview.hidden) render();
    }
    function show() {
        if (!hub.open) hub.showModal();
        select(activeTab || 'list');
    }
    function drop(key) {
        const tab = tabs.get(key);
        if (!tab) return;
        clearInterval(tab.wait);
        tab.frame.remove();
        tab.box.remove();
        tabs.delete(key);
        if (activeTab === key) select('list');
    }
    function openSession(n, mode) {
        const key = n._id + ':' + mode;
        if (tabs.has(key)) { select(key); return; }
        const title = n.name + ' · ' + labels[mode];
        const frame = el('iframe'), box = el('div'), opener = button(title, () => select(key));
        frame.title = title;
        const close = button('×', () => drop(key));
        close.setAttribute('aria-label', 'Закрыть ' + title);
        box.append(opener, close);
        bar.append(box);
        const tab = { frame, box, button: opener, node: n._id };
        tabs.set(key, tab);
        const url = new URL(location.pathname, location.origin);
        const params = new URLSearchParams(location.search);
        for (const name of ['key', 'sitestyle', 'locale']) if (params.has(name)) url.searchParams.set(name, params.get(name));
        const panel = mode < 10 ? 12 : mode;
        // The server decodes "node", including @ and $ in MeshAgent IDs.
        // The legacy client-side gotonode parser does not URL-decode them.
        url.searchParams.set('node', n._id.split('/')[2]);
        url.searchParams.set('viewmode', panel);
        url.searchParams.set('hide', 16);
        frame.src = url.href;
        hub.insertBefore(frame, find('.mes-notice'));
        select(key);
        // Only a local click in this page may initiate a connection. A URL
        // on its own must never trigger PowerShell or other remote actions.
        if (mode === 10) return;
        let ticks = 0;
        tab.wait = setInterval(() => {
            const w = frame.contentWindow;
            if (++ticks > 150) {
                clearInterval(tab.wait);
                if (activeTab === key) notice('Не удалось подключиться. Проверьте доступ и состояние устройства.');
                return;
            }
            if (!w || !w.currentNode || w.currentNode._id !== n._id || w.xxcurrentView !== panel) return;
            clearInterval(tab.wait);
            const control = w.document.getElementById({11:'connectbutton1',12:'connectbutton2',13:'p13Connect'}[panel]);
            if (!control || control.disabled || w.xxdialogMode || !(w.currentNode.conn & 1)) return;
            if (mode < 10 && !w.terminal && w.isWindowsNode(w.currentNode)) w.cmtermaction(mode, 0);
            else if ((panel === 11 && !w.desktop) || (panel === 12 && !w.terminal) || (panel === 13 && !w.files)) control.click();
        }, 100);
    }

    function invite(n) {
        const loopback = location.protocol === 'http:' && ['localhost','127.0.0.1'].includes(location.hostname);
        if (!loopback && ((features & 2) || location.protocol !== 'https:')) {
            notice('Для запроса камеры нужен HTTPS-сервер с DNS-именем в режиме WAN или Hybrid. В режиме LAN приглашения в чат недоступны.');
            return;
        }
        const chat = window.open('about:blank', '_blank', 'width=600,height=680');
        if (!chat) { notice('Разрешите всплывающее окно для видеочата.'); return; }
        const responseid = crypto.randomUUID();
        invitations.set(responseid, chat);
        setTimeout(() => {
            if (invitations.delete(responseid)) {
                chat.close();
                notice('Сервер не подтвердил запрос камеры. Проверьте права и версию сервера. На localhost доступен только локальный агент.');
            }
        }, 12000);
        meshserver.send({ action: 'meshmessenger', nodeid: n._id, camera: true, responseid });
        notice('Запрошена камера на «' + n.name + '». Видео появится только после подтверждения в чате.');
    }
    function clearWake(id) {
        clearTimeout(pendingWake.get(id)?.timer);
        pendingWake.delete(id);
    }
    function finishWake(id, text) {
        const request = pendingWake.get(id);
        if (!request) return;
        clearWake(id);
        notice(request.name + ' · ' + text);
        render();
    }
    function wake(n) {
        if (pendingWake.has(n._id) || (n.conn & 1)) return;
        const responseid = 'mes-wake-' + (++wakeId);
        const request = { name: n.name, responseid, status: 'Запрос пробуждения отправлен.' };
        request.timer = setTimeout(() => finishWake(n._id, 'Сервер не подтвердил отправку. Проверьте соединение.'), 20000);
        pendingWake.set(n._id, request);
        notice('');
        render();
        meshserver.send({ action: 'wakedevices', nodeids: [n._id], responseid });
    }
    function wakeResult(msg) {
        const match = [...pendingWake].find(([, req]) => req.responseid === msg.responseid);
        if (!match) return;
        const [id, request] = match;
        if (request.accepted) return;
        let text = 'Не удалось отправить запрос. Проверьте права на устройство.';
        if (msg.result === 'No network information for this device' || msg.result === 'No known MAC addresses for this device') {
            text = 'Нет MAC-адреса. Сначала подключите агент в рабочем состоянии.';
        } else if (typeof msg.relays === 'number') {
            if (msg.relays || msg.serverSent) {
                clearTimeout(request.timer);
                request.accepted = true;
                request.status = 'Отправителей WoL — ' + (msg.relays + (msg.serverSent ? 1 : 0)) + '. Ждём подключения агента до 3 минут.';
                request.timer = setTimeout(() => finishWake(id, 'Агент не подключился за 3 минуты. Проверьте Wake-on-LAN в BIOS и настройках адаптера, а также наличие отправителя в сети ПК.'), 180000);
                render();
                return;
            }
            text = 'Нет доступного отправителя WoL. Оставьте включённый агент с правом пробуждения в той же локальной сети.';
        }
        finishWake(id, text);
    }
    function canUseTerminal(n, rights) {
        return n.mtype === 2 && (rights & 8) && (n.agent?.caps & 2) && (rights === 0xFFFFFFFF || !(rights & 512));
    }
    function checkWake() {
        for (const [id] of pendingWake) {
            const node = (nodes || []).find(n => n && n._id === id);
            if (!node || !(GetNodeRights(node) & 64)) { clearWake(id); continue; }
            if (!(node.conn & 1)) continue;
            clearWake(id);
            notice(node.name + ' · Агент подключился.');
            if (isWindowsNode(node) && canUseTerminal(node, GetNodeRights(node))) {
                // Require a fresh click after the machine wakes. Never queue commands.
                find('.mes-notice').append(' ', button('Открыть PowerShell', () => {
                    const current = (nodes || []).find(n => n && n._id === id);
                    if (current && (current.conn & 1) && isWindowsNode(current) && canUseTerminal(current, GetNodeRights(current))) openSession(current, 9);
                    else notice('PowerShell сейчас недоступен. Проверьте подключение и права.');
                }));
            }
        }
    }
    // Сервер отбрасывает координаты при выключенной геолокации домена.
    // Не вычисляем положение по имени, ОС или адресу устройства в браузере.
    function point(n) {
        if (!(features & 0x8000)) return null;
        for (const [key, source] of [['userloc','Вручную'],['gpsloc','GPS'],['wifiloc','Wi-Fi'],['localiploc','IP, примерно'],['iploc','IP, примерно']]) {
            if (typeof n[key] !== 'string') continue;
            const parts = n[key].split(',');
            if (!parts[0]?.trim() || !parts[1]?.trim()) continue;
            const lat = Number(parts[0]), lon = Number(parts[1]);
            if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon, source, key };
        }
    }
    function editLocation(n, loc) {
        const value = prompt('Широта, долгота (например 55.75, 37.62). Очистите поле, чтобы убрать ручную метку.', loc ? loc.lat + ', ' + loc.lon : '');
        if (value == null) return;
        const coords = value.trim() ? value.split(',').map(p => p.trim() ? Number(p) : NaN) : [];
        if (coords.length && !(coords.length === 2 && Math.abs(coords[0]) <= 90 && Math.abs(coords[1]) <= 180)) {
            notice('Неверные координаты. Широта от −90 до 90, долгота от −180 до 180.');
            return;
        }
        if (!coords.length && !n.userloc) return;
        meshserver.send({action:'changedevice',nodeid:n._id,userloc:coords});
    }
    function setZoom(z, x, y) {
        const cx = x ?? (world.offsetWidth <= scroll.clientWidth ? 0.5 : (scroll.scrollLeft + scroll.clientWidth / 2) / world.offsetWidth);
        const cy = y ?? (world.offsetHeight <= scroll.clientHeight ? 0.5 : (scroll.scrollTop + scroll.clientHeight / 2) / world.offsetHeight);
        zoom = Math.max(1, Math.min(16,z));
        world.style.setProperty('--mes-zoom', zoom);
        scroll.scrollLeft = cx * world.offsetWidth - scroll.clientWidth / 2;
        scroll.scrollTop = cy * world.offsetHeight - scroll.clientHeight / 2;
    }
    function render() {
        if (!userinfo || !serverinfo) return;
        checkWake();
        if (hub.open && activeTab === 'js') reports.refresh();
        if (!hub.open || overview.hidden) return;
        const query = search.value.toLowerCase().trim();
        const list = (nodes || []).filter(n => n && (!online.checked || (n.conn & 1)) &&
            [n.name, n.rname, meshes[n.meshid]?.name].some(s => s && s.toLowerCase().includes(query)));
        find('.mes-toolbar span').textContent = 'В сети ' + list.filter(n => n.conn & 1).length + ' из ' + list.length;
        rows.replaceChildren();
        world.replaceChildren();
        const places = new Map();
        const geoEnabled = (features & 0x8000) !== 0;
        let count = 0, hasLocalIP = false;
        for (const n of list) {
            const row = el('article'), info = el('div'), actions = el('div');
            const rights = GetNodeRights(n), admin = rights === 0xFFFFFFFF, live = !!(n.conn & 1);
            const caps = n.agent?.caps || 0;
            info.append(el('strong', n.name), el('small', (live ? 'В сети' : 'Агент не в сети') + ' · ' + (meshes[n.meshid]?.name || 'Без группы')));
            row.classList.toggle('online',live);
            row.append(info, actions);
            rows.append(row);
            function action(mode) { actions.append(button(labels[mode], () => openSession(n, mode))); }
            action(10);
            if (live && n.mtype === 2) {
                if ((rights & (8|256)) && (caps & 1) && (admin || !(rights & 65536))) action(11);
                if (reports?.canRun(n)) actions.append(button('Скрипты', () => select('js', n._id)));
                if (canUseTerminal(n, rights)) {
                    if (isWindowsNode(n)) { action(9); action(6); } else action(12);
                }
                if ((rights & 8) && (caps & 4) && (admin || !(rights & 1024))) action(13);
                if ((rights & 8) && (rights & 16384)) actions.append(button('Запросить камеру', () => invite(n)));
            } else if (!live && n.mtype === 2 && (rights & 64)) {
                const request = pendingWake.get(n._id);
                if (request) {
                    const status = el('small', request.status);
                    status.setAttribute('role', 'status');
                    info.append(status);
                    actions.append(button('Прекратить ожидание', () => { clearWake(n._id); render(); }));
                } else actions.append(button('Разбудить', () => wake(n)));
            }
            if (!earth.hidden && geoEnabled) {
                const loc = point(n);
                if (loc) {
                    count++;
                    const x = (loc.lon + 180) / 360, y = (90 - loc.lat) / 180;
                    const key = loc.lat + ',' + loc.lon;
                    if (!places.has(key)) places.set(key, { x, y, devices: [] });
                    places.get(key).devices.push({ name:n.name, live, source:loc.source, row, actions });
                    // GeoIP определяет район выхода в интернет, а не адрес здания.
                    if (loc.key === 'localiploc') hasLocalIP = true;
                    const approximate = loc.key === 'localiploc' || loc.key === 'iploc';
                    const label = approximate ? (live ? loc.source : 'Последний IP, примерно') :
                        loc.source + ' · ' + loc.lat.toFixed(3) + ', ' + loc.lon.toFixed(3);
                    actions.append(button(label, () => setZoom(Math.max(4,zoom),x,y)));
                }
                if (!loc) info.append(el('small', (rights & 4) ? 'Координаты не указаны' : 'Для установки метки обратитесь к администратору'));
                if (rights & 4) actions.append(button(loc ? 'Изменить точку' : 'Указать точку', () => editLocation(n, loc)));
            }
        }
        for (const {x, y, devices} of places.values()) {
            let index = 0;
            const label = devices.length === 1 ? devices[0].name : devices.length + ' ПК';
            const marker = button(label, () => {
                const device = devices[index];
                device.row.scrollIntoView({ block:'nearest' });
                device.actions.firstChild.focus({ preventScroll:true });
                if (devices.length > 1) {
                    notice(device.name + ' · ' + (index + 1) + ' из ' + devices.length + '. Нажмите метку ещё раз для перехода к следующему ПК.');
                    index = (index + 1) % devices.length;
                }
            }, 'mes-pin');
            marker.classList.toggle('online', devices.some(d => d.live));
            marker.style.left = x * 100 + '%';
            marker.style.top = y * 100 + '%';
            marker.title = devices.map(d => d.name + ' · ' + d.source).join('\n');
            world.append(marker);
        }
        if (!list.length) rows.append(el('p', (nodes || []).length ? 'Нет совпадений' : 'Пока нет доступных устройств. Добавьте компьютер в разделе «Мои устройства».'));
        if (earth.hidden) return;
        // Пустая карта не позволяет отличить отключённый модуль от отсутствия координат.
        scroll.hidden = count === 0;
        for (const control of hub.querySelectorAll('.mes-mapbar button')) control.hidden = scroll.hidden;
        const summary = find('.mes-mapbar small');
        if (!geoEnabled) {
            summary.textContent = 'Геолокация отключена для этого домена. Администратор может включить geoLocation в config.json и перезапустить сервер. Список ПК доступен ниже.';
        } else if (!count) {
            summary.textContent = list.length ? 'Нет координат. Нажмите «Указать точку» рядом с ПК. Кнопка доступна с правом управления устройством.' : 'Нет устройств для отображения на карте.';
        } else {
            summary.textContent = 'На карте ' + count + ' из ' + list.length + ' · NASA Blue Marble';
        }
        if (geoEnabled && geoIP === 'missing') summary.append(' База geoip-city.mmdb не загружена.');
        if (hasLocalIP) {
            const credit = el('a', 'IP Geolocation by DB-IP');
            credit.href = 'https://db-ip.com/';
            credit.target = '_blank';
            credit.rel = 'noopener noreferrer';
            summary.append(' · Метка по IP показывает примерное место выхода в интернет · ', credit);
        }
    }
    function init() {
        document.body.append(hub);
        const targets = ['SearchInput', 'connectbutton1span', 'connectbutton2span', 'p13Connectspan'];
        if (!document.getElementById('p13Connectspan')) targets.push('p13Connect');
        for (const id of targets) document.getElementById(id)?.before(button(mesMode ? 'MES · Все ПК' : 'Все ПК', show, 'mes-launch btn btn-success btn-sm'));
        hub.addEventListener('keydown', e => e.stopPropagation());
        hub.addEventListener('keyup', e => e.stopPropagation());
        find('.mes-hide').onclick = () => hub.close();
        find('.mes-list').onclick = () => select('list');
        find('.mes-map').onclick = () => select('map');
        find('.mes-mapbar button').onclick = () => setZoom(zoom / 2);
        find('.mes-mapbar button + button').onclick = () => setZoom(zoom * 2);
        find('.mes-fit').onclick = () => setZoom(1, 0.5, 0.5);
        search.oninput = online.onchange = render;
        window.addEventListener('beforeunload', e => { if (tabs.size) { e.preventDefault(); e.returnValue = ''; } });
    }
    window.mesHub = {
        message(msg) {
            reports?.message(msg);
            if (msg.action === 'cameraInvite' && invitations.has(msg.responseid)) {
                const chat = invitations.get(msg.responseid);
                invitations.delete(msg.responseid);
                const url = new URL('messenger', location.href);
                url.searchParams.set('id', msg.room);
                url.searchParams.set('askcamera', '1');
                url.searchParams.set('camera', msg.ticket);
                if (!chat.closed) chat.location.replace(url.href);
            }
            if (msg.action === 'wakedevices') wakeResult(msg);
            if ((hub.open || pendingWake.size) && ['nodes','event','meshes','nodechange'].includes(msg.action) && !refreshTimer) {
                refreshTimer = setTimeout(() => { refreshTimer = null; render(); }, 180);
            }
        },
        disconnect() {
            for (const key of tabs.keys()) drop(key);
            hub.close();
            reports?.disconnect();
            rows.replaceChildren();
            world.replaceChildren();
            for (const id of pendingWake.keys()) clearWake(id);
            for (const chat of invitations.values()) chat.close();
            invitations.clear();
            notice('');
        }
    };
    document.addEventListener('DOMContentLoaded', init);
})();
