# Автообновление MyCenter

Схема рассчитана на существующий сервер Ubuntu с Docker Compose, каталогом
`/opt/mycenter` из [README](README.md) и публичным репозиторием
`Deniskish/Remote-control-mes`. Включать её на сервере с другой структурой
до сверки путей, хранилищ и способа отката нельзя.

## Как обновляется сервер

GitHub Actions проверяет изменения в pull request и после push в main.
Проверки включают Node.js 24, тесты, конфигурацию Compose и сборку образа.
Раз в пять минут сервер запрашивает текущий SHA main и проверяет результат
последнего push для этого же SHA через [GitHub API](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow).
Ручной запуск и проверки из pull request не инициируют обновление.

Сервер получает код напрямую из GitHub по HTTPS. SSH-ключ и секреты сервера
в Actions не нужны. Сборка на сервере повторная, поэтому версии базового
образа и внешних пакетов могут отличаться от сборки CI. Существующий
update.sh выполняет резервное копирование, пересоздаёт контейнер, проверяет
его состояние и при ошибке пытается вернуть предыдущий релиз. Во время
копирования и замены контейнера активные подключения прерываются.

## Первое включение

1. Ограничьте запись в main доверенными участниками и защитите ветку от
   принудительного обновления. Права на запись в main дают возможность
   менять код приложения на рабочем сервере.
2. Опубликуйте правки и дождитесь успешной проверки MyCenter production checks
   для push в main. Сверьте историю Git и файлы deploy с установленной версией.
   Если сервер использовал другой репозиторий или отдельный Git bundle,
   сначала сопоставьте исходники и рабочий конфиг. Сохраните локальные изменения.
3. Проведите первый выпуск по разделу [Update and rollback](README.md#update-and-rollback)
   с проверенным коммитом. Этот выпуск меняет инструменты деплоя, поэтому
   его устанавливают до включения таймера. Проверьте здоровье контейнера,
   совпадение тега с HEAD и наличие текущих инструментов.

Выполните на подтверждённом сервере от root после первого выпуска.

```bash
set -e
cd /opt/mycenter/src
test -z "$(git status --porcelain)"
test "$(git rev-parse --short=12 HEAD)" = "$(cat /opt/mycenter/state/current-image-tag)"
test "$(docker inspect -f '{{.State.Health.Status}}' mycenter)" = healthy
test -x /opt/mycenter/deploy/current-tools/update.sh
install -m 0750 -o root -g root deploy/auto-update.sh /usr/local/sbin/mycenter-auto-update
install -m 0644 -o root -g root deploy/mycenter-auto-update.{service,timer} /etc/systemd/system/
systemctl daemon-reload
/usr/local/sbin/mycenter-auto-update --check
systemctl enable --now mycenter-auto-update.timer
systemctl list-timers mycenter-auto-update.timer
```

Режим `--check` может получить Git-объекты, но оставляет HEAD и контейнер
без изменений. Подробности последнего запуска показывает
`journalctl -u mycenter-auto-update.service -n 60 --no-pager`.

## Когда требуется вмешательство

Таймер принимает только потомков текущего коммита с чистым рабочим деревом.
Изменения в `deploy/`, `.github/workflows/` и `.dockerignore` требуют
отдельной проверки. Для обновления этих файлов приостановите таймер,
дождитесь окончания текущей операции, выполните обычный ручной выпуск и
повторите установку инструментов выше.

Для паузы выполните `systemctl disable --now mycenter-auto-update.timer`.
Проверьте `systemctl status mycenter-auto-update.service` и дождитесь завершения
активного обновления. Для отката работающего релиза при наличии предыдущего
снимка используйте `/opt/mycenter/deploy/current-tools/update.sh --rollback`.
При наличии `state/maintenance-incomplete` следуйте разделу восстановления
[README](README.md). Не удаляйте маркер вручную.

При несовпадении HEAD и тега работающей версии автоматические обновления
останавливаются. Разберитесь с причиной, сверьте снимок и исходники, затем
выпустите исправленный коммит вручную и проверьте `--check` до включения
таймера. Это исключает автоматический возврат к только что отменённой версии.
