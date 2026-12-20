/**
* @description MeshCentral device file download relay module
* @author Ylian Saint-Hilaire
* @copyright Intel Corporation 2018-2022
* @license Apache-2.0
* @version v0.0.1
*/

/*jslint node: true */
/*jshint node: true */
/*jshint strict:false */
/*jshint -W097 */
/*jshint esversion: 6 */
"use strict";

module.exports.CreateMeshDeviceFile = function (parent, ws, res, req, domain, user, meshid, nodeid) {
    var obj = {};
    obj.ws = ws;
    obj.res = res;
    obj.user = user;
    obj.ruserid = null;
    obj.req = req; // Used in multi-server.js
    obj.id = req.query.id;
    obj.file = req.query.f;

    // Check relay authentication
    if ((user == null) && (obj.req.query != null) && (obj.req.query.rauth != null)) {
        const rcookie = parent.parent.decodeCookie(obj.req.query.rauth, parent.parent.loginCookieEncryptionKey, 240); // Cookie with 4 hour timeout
        if (rcookie != null) { if (rcookie.ruserid != null) { obj.ruserid = rcookie.ruserid; } }
    }

    // Relay session count (we may remove this in the future)
    obj.relaySessionCounted = true;
    parent.relaySessionCount++;

    // Mesh Rights
    const MESHRIGHT_EDITMESH = 1;
    const MESHRIGHT_MANAGEUSERS = 2;
    const MESHRIGHT_MANAGECOMPUTERS = 4;
    const MESHRIGHT_REMOTECONTROL = 8;
    const MESHRIGHT_AGENTCONSOLE = 16;
    const MESHRIGHT_SERVERFILES = 32;
    const MESHRIGHT_WAKEDEVICE = 64;
    const MESHRIGHT_SETNOTES = 128;
    const MESHRIGHT_REMOTEVIEW = 256;
    const MESHRIGHT_NOFILES = 1024;
    function canDownload(rights, mesh) {
        return mesh != null && (rights & MESHRIGHT_REMOTECONTROL) && (rights === 0xFFFFFFFF || !(rights & MESHRIGHT_NOFILES));
    }

    // Site rights
    const SITERIGHT_SERVERBACKUP = 1;
    const SITERIGHT_MANAGEUSERS = 2;
    const SITERIGHT_SERVERRESTORE = 4;
    const SITERIGHT_FILEACCESS = 8;
    const SITERIGHT_SERVERUPDATE = 16;
    const SITERIGHT_LOCKED = 32;

    // Clean a IPv6 address that encodes a IPv4 address
    function cleanRemoteAddr(addr) { if (addr.startsWith('::ffff:')) { return addr.substring(7); } else { return addr; } }

    // Disconnect
    obj.close = function (arg) {
        if (obj.ws != null) {
            if ((arg == 1) || (arg == null)) { try { obj.ws.close(); parent.parent.debug('relay', 'FileRelay: Soft disconnect (' + obj.req.clientIp + ')'); } catch (ex) { console.log(e); } } // Soft close, close the websocket
            if (arg == 2) { try { obj.ws._socket._parent.end(); parent.parent.debug('relay', 'FileRelay: Hard disconnect (' + obj.req.clientIp + ')'); } catch (ex) { console.log(e); } } // Hard close, close the TCP socket
        } else if (obj.res != null) {
            if (res.headersSent) res.destroy(); else res.sendStatus(404);
        }

        // Aggressive cleanup
        delete obj.ws;
        delete obj.res;
        delete obj.peer;
    };

    // If there is no authentication, drop this connection
    if ((obj.id == null) || ((obj.user == null) && (obj.ruserid == null))) { try { obj.close(); parent.parent.debug('relay', 'FileRelay: Connection with no authentication (' + obj.req.clientIp + ')'); } catch (e) { console.log(e); } return; }

    obj.sendAgentMessage = function (command, user, domainid) {
        var rights, mesh;
        if (command.nodeid == null) return false;
        var splitnodeid = command.nodeid.split('/');
        // Check that we are in the same domain and the user has rights over this node.
        if ((splitnodeid[0] == 'node') && (splitnodeid[1] == domainid)) {
            // Get the user object
            // See if the node is connected
            var agent = parent.wsagents[command.nodeid];
            if (agent != null) {
                // Check if we have permission to send a message to that node
                rights = parent.GetNodeRights(user, agent.dbMeshKey, agent.dbNodeKey);
                mesh = parent.meshes[agent.dbMeshKey];
                if (canDownload(rights, mesh)) {
                    command.rights = rights;                    // Add user rights flags to the message
                    if (typeof command.consent == 'number') { command.consent = command.consent | mesh.consent; } else { command.consent = mesh.consent; } // Add user consent
                    if (typeof domain.userconsentflags == 'number') { command.consent |= domain.userconsentflags; } // Add server required consent flags
                    command.username = user.name;               // Add user name
                    command.realname = user.realname;           // Add real name
                    if (typeof domain.desktopprivacybartext == 'string') { command.privacybartext = domain.desktopprivacybartext; } // Privacy bar text
                    delete command.nodeid;                      // Remove the nodeid since it's implyed.
                    try { agent.send(JSON.stringify(command)); } catch (ex) { return false; }
                    return true;
                }
            } else {
                // Check if a peer server is connected to this agent
                var routing = parent.parent.GetRoutingServerIdNotSelf(command.nodeid, 1); // 1 = MeshAgent routing type
                if (routing != null) {
                    // Check if we have permission to send a message to that node
                    rights = parent.GetNodeRights(user, routing.meshid, command.nodeid);
                    mesh = parent.meshes[routing.meshid];
                    if (canDownload(rights, mesh)) {
                        command.rights = rights;                // Add user rights flags to the message
                        if (typeof command.consent == 'number') { command.consent = command.consent | mesh.consent; } else { command.consent = mesh.consent; } // Add user consent
                        if (typeof domain.userconsentflags == 'number') { command.consent |= domain.userconsentflags; } // Add server required consent flags
                        command.username = user.name;           // Add user name
                        command.realname = user.realname;       // Add real name
                        if (typeof domain.desktopprivacybartext == 'string') { command.privacybartext = domain.desktopprivacybartext; } // Privacy bar text
                        parent.parent.multiServer.DispatchMessageSingleServer(command, routing.serverid);
                        return true;
                    }
                }
            }
        }
        return false;
    };

    function performRelay() {
        if (obj.id == null) { try { obj.close(); } catch (e) { } return; } // Attempt to connect without id, drop this.
        if (obj.ws != null) { obj.ws._socket.setKeepAlive(true, 240000); } // Set TCP keep alive

        // Check the peer connection status
        {
            var relayinfo = parent.wsrelays[obj.id];
            if (relayinfo) {
                if (relayinfo.state == 1) {

                    // Check that at least one connection is authenticated
                    if ((obj.authenticated != true) && (relayinfo.peer1.authenticated != true)) {
                        if (ws) { ws.close(); }
                        parent.parent.debug('relay', 'FileRelay without-auth: ' + obj.id + ' (' + obj.req.clientIp + ')');
                        delete obj.id;
                        delete obj.ws;
                        delete obj.peer;
                        return;
                    }

                    // Connect to peer
                    obj.peer = relayinfo.peer1;
                    obj.peer.peer = obj;
                    relayinfo.peer2 = obj;
                    relayinfo.state = 2;

                    // Remove the timeout
                    if (relayinfo.timeout) { clearTimeout(relayinfo.timeout); delete relayinfo.timeout; }

                    const httpSide = relayinfo.peer1.res ? relayinfo.peer1 : relayinfo.peer2;
                    const agentws = httpSide.peer.ws, file = httpSide.file;
                    agentws.res = httpSide.res;
                    agentws.file = file;
                    agentws.downloadHeaders = httpSide.req.headers;
                    agentws._socket.resume(); // Release the traffic
                    try { agentws.send('c'); } catch (ex) { } // Send connect to agent
                    try { agentws.send(JSON.stringify({ type: 'options', file: file })); } catch (ex) { } // Send options to agent
                    try { agentws.send('10'); } catch (ex) { } // Send file transfer protocol to agent

                    parent.parent.debug('relay', 'FileRelay connected: ' + obj.id + ' (' + obj.req.clientIp + ' --> ' + obj.peer.req.clientIp + ')');

                    // Log the connection
                    if (obj.user != null) {
                        var event = { etype: 'relay', action: 'relaylog', domain: domain.id, userid: obj.user._id, username: obj.user.name, msg: "Started file transfer session" + ' \"' + obj.id + '\" from ' + obj.peer.req.clientIp + ' to ' + req.clientIp, protocol: req.query.p, nodeid: req.query.nodeid };
                        parent.parent.DispatchEvent(['*', obj.user._id], obj, event);
                    }
                } else {
                    // Connected already, drop this connection.
                    if (obj.ws) { obj.ws.close(); }
                    parent.parent.debug('relay', 'FileRelay duplicate: ' + obj.id + ' (' + obj.req.clientIp + ')');
                    delete obj.id;
                    delete obj.ws;
                    delete obj.peer;
                    return;
                }
            } else {
                // Wait for other relay connection
                parent.wsrelays[obj.id] = { peer1: obj, state: 1, timeout: setTimeout(closeBothSides, 30000) };
                parent.parent.debug('relay', 'FileRelay holding: ' + obj.id + ' (' + obj.req.clientIp + ') ' + (obj.authenticated ? 'Authenticated' : ''));
                if (obj.ws != null) {
                    // Websocket connection
                    obj.ws._socket.pause();

                    // Check if a peer server has this connection
                    if (parent.parent.multiServer != null) {
                        var rsession = parent.wsPeerRelays[obj.id];
                        if ((rsession != null) && (rsession.serverId > parent.parent.serverId)) {
                            // We must initiate the connection to the peer
                            parent.parent.multiServer.createPeerRelay(ws, req, rsession.serverId, obj.req.session.userid);
                            delete parent.wsrelays[obj.id];
                            return;
                        } else {

                            // Unexpected connection, drop it
                            if (obj.ws) { obj.ws.close(); }
                            parent.parent.debug('relay', 'FileRelay unexpected connection: ' + obj.id + ' (' + obj.req.clientIp + ')');
                            delete obj.id;
                            delete obj.ws;
                            delete obj.peer;
                            return;
                        }
                    }
                } else {
                    // HTTP connection, Send message to other peers that we have this connection
                    if (parent.parent.multiServer != null) { parent.parent.multiServer.DispatchMessage(JSON.stringify({ action: 'relay', id: obj.id })); }
                    return;
                }
            }
        }

        // Websocket handling
        if (obj.ws != null) {
            // When data is received from the mesh relay web socket
            obj.ws.on('message', function (data, isBinary) {
                if (!this.res || this.res.destroyed || this.res.writableEnded) return;
                const response = this.res;
                if (typeof data === 'string' || isBinary === false) {
                    let cmd;
                    try { cmd = JSON.parse(data.toString()); } catch (ex) { }
                    if (!cmd || cmd.op !== 'ok' || !Number.isSafeInteger(cmd.size) || cmd.size < 0 || this.transfer) {
                        if (!response.headersSent) response.sendStatus(cmd && cmd.op === 'cancel' ? 403 : 502);
                        else response.destroy();
                        closeBothSides();
                        return;
                    }
                    const range = downloadRange(this.downloadHeaders, cmd.size, cmd.mtime);
                    if (response.downloadRetry) {
                        const retry = response.downloadRetry;
                        if (!range.etag || range.etag !== retry.etag) { response.destroy(); closeBothSides(); return; }
                        this.transfer = { skip: retry.offset, left: retry.left };
                        return;
                    }
                    if (range.etag) response.set({ 'Accept-Ranges': 'bytes', 'ETag': range.etag });
                    if (range.status === 416) {
                        response.status(416).set('Content-Range', 'bytes */' + cmd.size).end();
                        closeBothSides();
                        return;
                    }
                    if (range.status === 206) {
                        response.status(206).set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + cmd.size);
                    }
                    this.transfer = { skip: range.start, left: range.end - range.start + 1, end: range.end, etag: range.etag };
                    setContentDispositionHeader(response, 'application/octet-stream', this.file, this.transfer.left, 'file.bin');
                    response.flushHeaders();
                    if (this.transfer.left === 0) response.end();
                    return;
                }
                // MeshAgent streams from the beginning. Discard the prefix
                // without ever holding a whole remote file in server memory.
                const t = this.transfer;
                if (!t) {
                    if (response.headersSent) response.destroy(); else response.sendStatus(502);
                    closeBothSides();
                    return;
                }
                if (t.skip >= data.length) { t.skip -= data.length; return; }
                const chunk = data.subarray(t.skip, t.skip + t.left);
                t.skip = 0;
                t.left -= chunk.length;
                try {
                    if (t.left === 0) { response.end(chunk); return; }
                    if (!response.write(chunk) && !t.paused) {
                        t.paused = true;
                        this.pause();
                        response.once('drain', () => { t.paused = false; if (this.readyState === 1) this.resume(); });
                    }
                } catch (ex) { response.destroy(); closeBothSides(); }
            });

            // If error, close both sides of the relay.
            obj.ws.on('error', function (err) {
                parent.relaySessionErrorCount++;
                //console.log('FileRelay error from ' + obj.req.clientIp + ', ' + err.toString().split('\r')[0] + '.');
                closeBothSides();
            });

            // If the relay web socket is closed, close both sides.
            obj.ws.on('close', function (req) { closeBothSides(); });
        }
    }

    // Close both our side and the peer side.
    function closeBothSides() {
        if (obj.relaySessionCounted) { parent.relaySessionCount--; delete obj.relaySessionCounted; }

        if (obj.id != null) {
            var relayinfo = parent.wsrelays[obj.id];
            if (relayinfo != null) {
                clearTimeout(relayinfo.timeout);
                const http = obj.res ? obj : obj.peer;
                if (http && http.res && !http.res.writableEnded && !http.res.destroyed) {
                    const stream = http.peer && http.peer.ws && http.peer.ws.transfer;
                    if (stream && stream.etag && stream.left > 0 && !http.res.downloadRetry && http.retry) {
                        http.retry({ etag: stream.etag, offset: stream.end + 1 - stream.left, left: stream.left });
                    } else if (!http.res.headersSent) http.res.sendStatus(502);
                    else http.res.destroy(); // A partial stream must not look like a completed download.
                }
                if (relayinfo.state == 2) {
                    var peer = (relayinfo.peer1 == obj) ? relayinfo.peer2 : relayinfo.peer1;

                    // Disconnect the peer
                    try { if (peer.relaySessionCounted) { parent.relaySessionCount--; delete peer.relaySessionCounted; } } catch (ex) { console.log(ex); }
                    parent.parent.debug('relay', 'FileRelay disconnect: ' + obj.id + ' (' + obj.req.clientIp + ' --> ' + peer.req.clientIp + ')');
                    if (peer.ws) { try { peer.ws.close(); } catch (e) { } }

                    // Aggressive peer cleanup
                    delete peer.id;
                    delete peer.ws;
                    delete peer.res;
                    delete peer.peer;
                } else {
                    parent.parent.debug('relay', 'FileRelay disconnect: ' + obj.id + ' (' + obj.req.clientIp + ')');
                }

                if (obj.ws) { try { obj.ws.close(); } catch (ex) { } }
                delete parent.wsrelays[obj.id];
            }
        }

        // Aggressive cleanup
        delete obj.id;
        delete obj.ws;
        delete obj.res;
        delete obj.peer;
    }

    // Mark this relay session as authenticated if this is the user end.
    obj.authenticated = (user != null);
    if (obj.authenticated) {
        // Keep the original HTTP response open through one transient agent
        // disconnect. A fresh tunnel rechecks access and the file validator.
        obj.retry = function (state) {
            res.downloadRetry = state;
            res.removeListener('close', closeBothSides);
            const timer = setTimeout(function () {
                if (res.destroyed || res.writableEnded) return;
                if (!parent.users || parent.users[user._id] !== user) { res.destroy(); return; }
                req.query.id = require('crypto').randomBytes(12).toString('hex');
                module.exports.CreateMeshDeviceFile(parent, null, res, req, domain, user, meshid, nodeid);
            }, 1000);
            res.once('close', () => clearTimeout(timer));
        };
        // Send connection request to agent
        const rcookie = parent.parent.encodeCookie({ ruserid: user._id }, parent.parent.loginCookieEncryptionKey);
        const command = { nodeid: nodeid, action: 'msg', type: 'tunnel', userid: user._id, value: '*/devicefile.ashx?id=' + obj.id + '&rauth=' + rcookie, soptions: {} };
        parent.parent.debug('relay', 'FileRelay: Sending agent tunnel command: ' + JSON.stringify(command));
        if (obj.sendAgentMessage(command, user, domain.id) == false) { delete obj.id; parent.parent.debug('relay', 'FileRelay: Unable to contact this agent (' + obj.req.clientIp + ')'); }
    }

    // Set the content disposition header for a HTTP response.
    // Because the filename can't have any special characters in it, we need to be extra careful.
    function setContentDispositionHeader(res, type, name, size, altname) {
        if (name != null) { name = require('path').basename(name).split('\\').join('').split('/').join('').split(':').join('').split('*').join('').split('?').join('').split('"').join('').split('<').join('').split('>').join('').split('|').join('').split('\'').join(''); } else { name = altname; }
        try {
            var x = { 'Cache-Control': 'no-store', 'Content-Type': type, 'Content-Disposition': 'attachment; filename="' + encodeURIComponent(name) + '"' };
            if (typeof size == 'number') { x['Content-Length'] = size; }
            res.set(x);
        } catch (ex) {
            var x = { 'Cache-Control': 'no-store', 'Content-Type': type, 'Content-Disposition': 'attachment; filename="' + altname + '"' };
            if (typeof size == 'number') { x['Content-Length'] = size; }
            try { res.set(x); } catch (ex) { }
        }
    }

    // If this is not an authenticated session, or the session does not have routing instructions, just go ahead an connect to existing session.
    if (res) res.once('close', closeBothSides);
    performRelay();
    return obj;
};

// Single HTTP ranges for agents that report a file timestamp. Older agents
// still send full responses. Ignore If-Range if the file changed (HTTP 200).
function downloadRange(headers, size, mtime) {
    const range = { status: 200, start: 0, end: size - 1 };
    if (!Number.isSafeInteger(mtime) || mtime <= 0) return range;
    range.etag = '"' + size + '-' + mtime + '"';
    if (!headers || !headers.range || (headers['if-range'] && headers['if-range'] !== range.etag)) return range;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(headers.range);
    if (!match || (!match[1] && !match[2])) return range;
    if (match[1]) {
        range.start = Number(match[1]);
        if (match[2]) range.end = Math.min(range.end, Number(match[2]));
    } else {
        range.start = Math.max(0, size - Number(match[2]));
    }
    range.status = range.start > range.end ? 416 : 206;
    return range;
}
