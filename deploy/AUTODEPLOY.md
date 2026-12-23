# Обновление действующего FronControl

Сервер использует существующий проект Docker Compose `froncontrol` в
`/opt/froncontrol/deploy`. Внешний HTTPS обслуживает nginx. Порты контейнера
доступны только через loopback. Установщик для нового VPS и команды из
`deploy/README.md` для каталога `/opt/mycenter` здесь неприменимы.

## Как проходит выпуск

1. GitHub Actions проверяет push в main, запускает тесты на Linux с Node.js 24
   и собирает образ. Проверки pull request и ручные запуски не выпускают код.
2. Таймер systemd проверяет main каждые пять минут после завершения предыдущей
   проверки. Он сверяет SHA, репозиторий и статус push через
   [GitHub API](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow).
   Из нескольких быстрых push в работу попадает актуальная вершина main.
3. Сервер получает коммит из публичного GitHub по HTTPS, собирает свой образ
   `mycenter:mes-<12 знаков SHA>` и проверяет Windows-клиенты. Ключ SSH в
   GitHub не требуется. На сервере используются установленные отдельно
   скрипт, Compose и конфигурация. Образы CI и сервера собираются отдельно,
   версии внешних пакетов могут различаться.
4. После проверки места и конфигурации сервис кратко останавливается.
   В закрытом каталоге `/opt/froncontrol/backups/mes-*` сохраняются
   `.env`, конфиг, Compose и архив данных, файлов и веб-переопределений.
   Скрипт сравнивает архив с остановленными томами. Том с архивами сохраняется
   на месте. Снимки содержат секреты и должны оставаться закрытыми.
5. Скрипт меняет только тег в рабочем `.env` и проверяет здоровье контейнера
   и HTTPS через nginx. При ошибке во время переключения он пытается вернуть
   прежний образ и окружение. Откат приложения не восстанавливает базу из
   архива. Для несовместимых миграций данных нужен отдельный план.

## Контроль и откат

Команды выполняются на VPS от root. Проверка может загрузить Git-объекты,
но не переключает версию и не останавливает сервис.

```bash
systemctl list-timers mycenter-auto-update.timer
journalctl -u mycenter-auto-update.service -n 60 --no-pager
/usr/local/sbin/mycenter-auto-update --check
docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' froncontrol
df -h /opt/froncontrol
```

Чтобы приостановить обновления, выполните
`systemctl disable --now mycenter-auto-update.timer`.
Дождитесь завершения активного процесса. Для возврата к предыдущему
локальному образу запустите `/usr/local/sbin/mycenter-auto-update --rollback`.
При ошибке или ручном откате файл `/opt/froncontrol/releases/paused`
блокирует повторный выпуск. В нём записан путь к снимку. Проверьте логи,
активный тег, здоровье, состояние Git и исправление в main до снятия паузы.
При обрыве питания сначала сверьте рабочий `.env` и снимок.

После проверки исправления снимите паузу и включите таймер.

```bash
cd /opt/froncontrol/releases
if test -f paused; then mv paused "paused.reviewed-$(date +%s)"; fi
/usr/local/sbin/mycenter-auto-update --check
systemctl enable --now mycenter-auto-update.timer
```

## Границы автоматизации

Доступ к записи в main даёт возможность менять код приложения. Защитите
ветку от принудительной перезаписи и ограничьте круг участников.
Скрипт отклоняет расхождение истории, локальные изменения, смену Dockerfile,
точки входа, проверки здоровья, .dockerignore и workflow сборки. Такие
изменения требуют отдельного просмотра и ручного выпуска. Сам скрипт и
юниты systemd обновляются оператором, отдельно от кода приложения.

При обновлении инструментов на уже настроенном сервере проверьте файлы
в доверенном коммите и выполните из его корня следующие команды.

```bash
install -m 0750 -o root -g root deploy/auto-update.sh /usr/local/sbin/mycenter-auto-update
install -m 0644 -o root -g root deploy/mycenter-auto-update.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl restart mycenter-auto-update.timer
```

Для работы нужны чистый checkout в `/opt/froncontrol/releases/src`, файлы
`current-tag` и `original-tag` в каталоге releases и существующие именованные
тома. Скрипт сохраняет текущий и предыдущий автоматические образы, а также исходный образ сервера. Снимки локальные. Регулярно проверяйте место и храните резервную
копию вне VPS. При нехватке места скрипт останавливается до смены контейнера.
