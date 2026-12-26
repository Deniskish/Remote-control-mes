'use strict';

// Эти флаги общие для всего процесса. Установки всех доменов хранятся
// в одном реестре, поэтому отключать мониторинг только в меню недостаточно.
module.exports.resolveConsoleFeatures = function (features) {
    // Старые серверы без блока features продолжают работать как до обновления.
    if (features === undefined) return { mes: true, monitoring: true, multiScreen: true, scripts: true };

    // MeshCentral переводит ключи config.json в нижний регистр при чтении.
    // Явная конфигурация включает промышленный режим только по mes: true.
    const mes = features?.mes === true;
    const multiScreen = features?.multiscreen === undefined || features.multiscreen === true;
    return {
        mes,
        // Даже сохранённый токен не должен включать телеметрию в личном режиме.
        monitoring: mes && (features.monitoring === undefined || features.monitoring === true),
        // Вкладки удалённых сеансов полезны и без оборудования MES.
        multiScreen,
        scripts: multiScreen && (features?.scripts === undefined || features.scripts === true)
    };
};
