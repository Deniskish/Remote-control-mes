'use strict';

// Общие функции приглашений и ZIP нужны и в обычном режиме без вкладок.
// The server stores HTTPS share links even for a loopback-only HTTP panel.
// Keep saved links intact and only correct the scheme for this local listener.
function mesShareUrl(url) {
    if (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
        && url.startsWith('https://' + location.host + '/')) {
        return 'http:' + url.slice(6);
    }
    return url;
}

function mesArchiveStatus(data) {
    const old = document.getElementById('mesArchiveProgress');
    if (!data || data.msg == null) { if (old) old.remove(); return !!old; }
    if (!['zipping', 'zippingFile', 'ziperror'].includes(data.msg)) return false;
    const status = old || document.createElement('span');
    if (!old) {
        status.id = 'mesArchiveProgress';
        status.setAttribute('role', 'status');
        document.getElementById('p13Status').after(status);
    }
    const failed = data.msg === 'ziperror';
    const progress = Number.isFinite(data.progress) ? Math.round(data.progress) + '% ' : '';
    status.textContent = failed ? ' · Не удалось создать архив. Проверьте имя и свободное место. ' : ' · ZIP ' + progress;
    status.title = data.file || '';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = failed ? 'Закрыть' : 'Отменить ZIP';
    cancel.onclick = () => {
        if (failed) status.remove();
        else if (files) { files.sendText({action:'cancel'}); cancel.disabled = true; }
    };
    status.append(cancel);
    return true;
}

// Обычный экран и RDP используют разные способы входа. Подсказка общая
// для классической консоли и Bootstrap и не читает данные из формы.
function rdpLoginHelp() {
    return '<p>Введите имя и пароль учётной записи Windows на удалённом ПК. Для локальной записи оставьте домен пустым. PIN и пароль FyControl здесь не подходят.</p>' +
        '<p>На ПК должен быть включён удалённый рабочий стол, а у пользователя должно быть право входа по RDP. Windows Home не принимает такие подключения.</p>' +
        '<p>Чтобы увидеть текущий сеанс пользователя, выберите «Экран агента».</p>';
}
