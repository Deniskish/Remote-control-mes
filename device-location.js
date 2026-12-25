'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const ipaddr = require('ipaddr.js');
const { Reader } = require('mmdb-lib');

// Один справочник для всех доменов процесса. Для поиска не нужен запрос к внешнему API.
function createDeviceLocations(domains, dataPath, multiScreen) {
    const enabled = domain => multiScreen && domain.geolocation === true && domain.localgeoip === true;
    let reader;
    if (Object.values(domains).some(enabled)) {
        const file = path.join(dataPath, 'geoip-city.mmdb');
        try {
            reader = new Reader(fs.readFileSync(file));
        } catch (err) {
            console.warn('FyControl: cannot load ' + file + ' (' + err.message + '), manual markers remain available.');
        }
    }

    return {
        status(domain) {
            if (!enabled(domain)) return 'off';
            return reader ? 'ready' : 'missing';
        },
        forConsole(domain, node) {
            if (!enabled(domain)) return node;
            // Последний IP остаётся у отключённого агента. Не меняем запись в БД
            // или событие, которое сервер раздаёт другим подписчикам.
            const copy = { ...node };
            delete copy.iploc; // Старый ответ внешнего сервиса может относиться к другому адресу.
            if (reader && node.agent) copy.localiploc = lookup(reader, node.ip);
            return copy;
        }
    };
}

function lookup(reader, ip) {
    if (!net.isIP(ip)) return;
    const address = ipaddr.process(ip);
    if (address.range() !== 'unicast') return;
    // Повреждённая запись справочника не должна прерывать выдачу списка ПК.
    try {
        const loc = reader.get(address.toString())?.location;
        if (Number.isFinite(loc?.latitude) && Math.abs(loc.latitude) <= 90 &&
            Number.isFinite(loc.longitude) && Math.abs(loc.longitude) <= 180) {
            return loc.latitude + ',' + loc.longitude;
        }
    } catch { return; }
}

module.exports = { createDeviceLocations, lookup };
