const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

// ==========================================
// 1. SERVER CONFIGURATION
// ==========================================

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

//const ADMIN_TOKEN = process.env.FRS_ADMIN_TOKEN;
//const ENROLLMENT_TOKEN = process.env.FRS_ENROLLMENT_TOKEN;

//if (!ADMIN_TOKEN || !ENROLLMENT_TOKEN) {
//    throw new Error(
//        'Missing FRS_ADMIN_TOKEN or FRS_ENROLLMENT_TOKEN environment variable.'
//    );
//}


const DATA_FILE = path.join(__dirname, 'devices.json');



io.use((socket, next) => {
    const auth = socket.handshake.auth || {};

    if (
        auth.role === 'host' &&
        auth.token === ENROLLMENT_TOKEN
    ) {
        socket.data.role = 'host';
        return next();
    }

    if (
        auth.role === 'admin' &&
        auth.token === ADMIN_TOKEN
    ) {
        socket.data.role = 'admin';
        return next();
    }

    return next(new Error('Unauthorized connection.'));
});

// ==========================================
// 2. DEVICE REGISTRY
// ==========================================

function loadDevices() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const data = JSON.parse(
                fs.readFileSync(DATA_FILE, 'utf8')
            );

            for (const device of Object.values(data)) {
                device.online = false;
                delete device.socketId;
            }

            return data;
        }
    } catch (error) {
        console.error('Failed to load device registry:', error.message);
    }

    return {};
}

const devices = loadDevices();

function saveDevices() {
    try {
        fs.writeFileSync(
            DATA_FILE,
            JSON.stringify(devices, null, 2)
        );
    } catch (error) {
        console.error('Failed to save device registry:', error.message);
    }
}

// ==========================================
// 3. ACTIVE SESSION REGISTRY
// ==========================================

const activeViews = new Map();
const activeControls = new Map();
const activeKeepAwake = new Map();

// ==========================================
// 4. DEVICE LIST
// ==========================================

function getDeviceList() {
    return Object.values(devices).map(device => ({
        id: device.id,
        name: device.name,
        online: device.online,
        lastSeen: device.lastSeen,
        resolution: device.resolution || null
    }));
}

function broadcastDevices() {
    io.to('admins-room').emit(
        'device-list',
        getDeviceList()
    );
}

// ==========================================
// 5. AUTHENTICATION
// ==========================================

io.use((socket, next) => {
    const auth = socket.handshake.auth || {};

    if (
        auth.role === 'host' &&
        auth.token === ENROLLMENT_TOKEN
    ) {
        socket.data.role = 'host';
        return next();
    }

    if (
        auth.role === 'admin' &&
        auth.token === ADMIN_TOKEN
    ) {
        socket.data.role = 'admin';
        return next();
    }

    return next(new Error('Unauthorized connection.'));
});

// ==========================================
// 6. DASHBOARD ROUTES
// ==========================================

app.use(
    express.static(path.join(__dirname, 'public'))
);

app.get('/', (req, res) => {
    res.sendFile(
        path.join(__dirname, 'public', 'index.html')
    );
});

app.get('/health', (req, res) => {
    res.json({
        status: 'online',
        service: 'Function Remote Support',
        version: '0.03',
        connectedDevices: Object.values(devices)
            .filter(device => device.online).length
    });
});

// ==========================================
// 7. HELPER: STOP WATCHING
// ==========================================


// ==========================================
// 7. HELPER: STOP WATCHING
// ==========================================

function stopWatching(socket) {
    const deviceId = socket.data.watchingDevice;

    if (!deviceId) return;

    const viewers = activeViews.get(deviceId);

    if (viewers) {
        viewers.delete(socket.id);

        const device = devices[deviceId];

        // Restore the student's screen when this teacher stops watching.
        if (device?.online) {
            io.to(`device:${deviceId}`).emit('screen-on');
        }

        const awakeAdmins = activeKeepAwake.get(deviceId);

        if (awakeAdmins) {
            awakeAdmins.delete(socket.id);

            if (awakeAdmins.size === 0) {
                activeKeepAwake.delete(deviceId);

                if (device?.online) {
                    io.to(`device:${deviceId}`).emit('set-keep-awake', {
                        enabled: false
                    });
                }
            }
        }

        if (viewers.size === 0) {
            activeViews.delete(deviceId);

            if (device?.online) {
                io.to(`device:${deviceId}`).emit('set-keep-awake', {
                    enabled: false
                });

                io.to(`device:${deviceId}`).emit('stream-stop');
            }

            activeKeepAwake.delete(deviceId);
        }
    }

    if (activeControls.get(deviceId) === socket.id) {
        activeControls.delete(deviceId);

        io.to(`device:${deviceId}`).emit('control-disabled');

        socket.emit('control-status', {
            deviceId,
            enabled: false
        });
    }

    socket.data.watchingDevice = null;
}

// ==========================================
// 8. SOCKET CONNECTION HANDLING
// ==========================================

io.on('connection', socket => {

    const role = socket.data.role;

    console.log(
        `New connection: ${socket.id} [${role}]`
    );

    // ======================================
    // 9. STUDENT / HOST AGENT
    // ======================================

    if (role === 'host') {

        const {
            deviceId,
            deviceName
        } = socket.handshake.auth;

        if (
            typeof deviceId !== 'string' ||
            !/^[a-f0-9-]{16,64}$/i.test(deviceId) ||
            typeof deviceName !== 'string' ||
            deviceName.trim().length < 1 ||
            deviceName.length > 80
        ) {
            socket.disconnect(true);
            return;
        }

        const existing = devices[deviceId];

        if (
            existing?.online &&
            existing.socketId &&
            io.sockets.sockets.has(existing.socketId)
        ) {
            console.log(
                `Duplicate device connection rejected: ${deviceId}`
            );

            socket.disconnect(true);
            return;
        }

        socket.data.deviceId = deviceId;

        socket.join(`device:${deviceId}`);

        devices[deviceId] = {
            id: deviceId,
            name: deviceName.trim(),
            online: true,
            lastSeen: new Date().toISOString(),
            resolution: existing?.resolution || null,
            socketId: socket.id
        };

        saveDevices();
        broadcastDevices();

        console.log(
            `Student online: ${deviceName} (${deviceId})`
        );

        if (
            activeViews.has(deviceId) &&
            activeViews.get(deviceId).size > 0
        ) {
            socket.emit('stream-start');
        }

        // SCREEN INFORMATION
        socket.on('device-info', info => {
            if (!info || typeof info !== 'object') return;

            const device = devices[deviceId];

            if (!device || device.socketId !== socket.id) return;

            const { width, height } = info;

            if (
                !Number.isInteger(width) ||
                !Number.isInteger(height) ||
                width < 1 ||
                height < 1 ||
                width > 16384 ||
                height > 16384
            ) {
                return;
            }

            device.resolution = {
                width,
                height
            };

            device.lastSeen = new Date().toISOString();

            saveDevices();
            broadcastDevices();
        });

        // SCREEN FRAME TRANSMISSION
        socket.on('screen-data-stream', frame => {

            if (!Buffer.isBuffer(frame)) return;

            if (frame.length === 0 || frame.length > 1024 * 1024) {
                return;
            }

            const viewers = activeViews.get(deviceId);

            if (!viewers || viewers.size === 0) return;

            const payload = {
                deviceId,
                frame: frame.toString('base64')
            };

            for (const adminId of viewers) {
                io.to(adminId).emit('screen-data', payload);
            }
        });

        // STUDENT DISCONNECTION
        socket.on('disconnect', () => {

            const device = devices[deviceId];

            if (!device || device.socketId !== socket.id) {
                return;
            }

            device.online = false;
            device.lastSeen = new Date().toISOString();

            delete device.socketId;

            saveDevices();

            activeControls.delete(deviceId);
            activeKeepAwake.delete(deviceId);

            io.to('admins-room').emit('device-stream-ended', {
                deviceId
            });

            broadcastDevices();

            console.log(
                `Student offline: ${device.name}`
            );
        });

        return;
    }

    // ======================================
    // 10. TEACHER / ADMIN DASHBOARD
    // ======================================

    socket.join('admins-room');

    socket.data.watchingDevice = null;

    socket.emit('device-list', getDeviceList());

    // SELECT STUDENT DEVICE
    socket.on('watch-device', deviceId => {

        if (typeof deviceId !== 'string') return;

        const device = devices[deviceId];

        if (!device || !device.online) {
            socket.emit('session-error', {
                message: 'Selected student device is offline.'
            });

            return;
        }

        stopWatching(socket);

        let viewers = activeViews.get(deviceId);

        const isFirstViewer = !viewers || viewers.size === 0;

        if (!viewers) {
            viewers = new Set();
            activeViews.set(deviceId, viewers);
        }

        viewers.add(socket.id);

        socket.data.watchingDevice = deviceId;

        socket.emit('watch-started', {
            deviceId,
            name: device.name,
            resolution: device.resolution
        });

        if (isFirstViewer) {
            io.to(`device:${deviceId}`).emit('stream-start');
        }

        console.log(
            `Admin ${socket.id} is watching ${device.name}`
        );
    });

    // STOP VIEWING
    socket.on('stop-watching', () => {
        stopWatching(socket);
    });

    // BLANK STUDENT SCREEN
    socket.on('blank-screen', () => {

        const deviceId = socket.data.watchingDevice;
        if (!deviceId) return;

        const device = devices[deviceId];
        const viewers = activeViews.get(deviceId);

        if (!device || !device.online) return;
        if (!viewers || !viewers.has(socket.id)) return;

        io.to(`device:${deviceId}`).emit('blank-screen');
    });

    // RESTORE STUDENT SCREEN
    socket.on('screen-on', () => {

        const deviceId = socket.data.watchingDevice;
        if (!deviceId) return;

        const device = devices[deviceId];
        const viewers = activeViews.get(deviceId);

        if (!device || !device.online) return;
        if (!viewers || !viewers.has(socket.id)) return;

        io.to(`device:${deviceId}`).emit('screen-on');
    });

    // KEEP STUDENT SCREEN AWAKE
    socket.on('set-keep-awake', data => {

        const deviceId = socket.data.watchingDevice;
        if (!deviceId) return;
        if (!data || typeof data.enabled !== 'boolean') return;

        const device = devices[deviceId];
        const viewers = activeViews.get(deviceId);

        if (!device || !device.online) return;
        if (!viewers || !viewers.has(socket.id)) return;

        let awakeAdmins = activeKeepAwake.get(deviceId);

        if (!awakeAdmins) {
            awakeAdmins = new Set();
            activeKeepAwake.set(deviceId, awakeAdmins);
        }

        if (data.enabled) {
            awakeAdmins.add(socket.id);
        } else {
            awakeAdmins.delete(socket.id);
        }

        const enabled = awakeAdmins.size > 0;

        if (!enabled) {
            activeKeepAwake.delete(deviceId);
        }

        io.to(`device:${deviceId}`).emit('set-keep-awake', {
            enabled
        });
    });

    // ENABLE REMOTE CONTROL
    socket.on('enable-control', deviceId => {

        if (
            typeof deviceId !== 'string' ||
            socket.data.watchingDevice !== deviceId
        ) {
            return;
        }

        const device = devices[deviceId];

        if (!device || !device.online) {
            socket.emit('session-error', {
                message: 'Device is no longer online.'
            });

            return;
        }

        const currentController = activeControls.get(deviceId);

        if (
            currentController &&
            currentController !== socket.id
        ) {
            socket.emit('session-error', {
                message: 'Another teacher is controlling this device.'
            });

            return;
        }

        activeControls.set(deviceId, socket.id);

        io.to(`device:${deviceId}`).emit('control-enabled');

        socket.emit('control-status', {
            deviceId,
            enabled: true
        });

        console.log(
            `Remote control enabled: ${device.name}`
        );
    });

    // DISABLE REMOTE CONTROL
    socket.on('disable-control', deviceId => {

        if (typeof deviceId !== 'string') return;

        if (activeControls.get(deviceId) !== socket.id) {
            return;
        }

        activeControls.delete(deviceId);

        io.to(`device:${deviceId}`).emit('control-disabled');

        socket.emit('control-status', {
            deviceId,
            enabled: false
        });

        console.log(
            `Remote control disabled for ${deviceId}`
        );
    });

    // REMOTE MOUSE CLICK
    socket.on('remote-click', data => {

        const deviceId = socket.data.watchingDevice;

        if (!deviceId) return;

        if (activeControls.get(deviceId) !== socket.id) {
            return;
        }

        const device = devices[deviceId];

        if (!device || !device.online) return;

        if (
            !Number.isInteger(data?.x) ||
            !Number.isInteger(data?.y)
        ) {
            return;
        }

        const resolution = device.resolution;

        if (
            resolution &&
            (
                data.x < 0 ||
                data.y < 0 ||
                data.x >= resolution.width ||
                data.y >= resolution.height
            )
        ) {
            return;
        }

        io.to(`device:${deviceId}`).emit(
            'execute-click',
            {
                x: data.x,
                y: data.y
            }
        );
    });

    // REMOTE KEYBOARD INPUT
    socket.on('remote-type', data => {

        const deviceId = socket.data.watchingDevice;

        if (!deviceId) return;

        if (activeControls.get(deviceId) !== socket.id) {
            return;
        }

        const device = devices[deviceId];

        if (!device || !device.online) return;

        if (
            typeof data?.key !== 'string' ||
            data.key.length < 1 ||
            data.key.length > 30
        ) {
            return;
        }

        const allowedModifiers = [
            null,
            'control',
            'shift',
            'alt'
        ];

        if (
            data.modifier !== undefined &&
            !allowedModifiers.includes(data.modifier)
        ) {
            return;
        }

        io.to(`device:${deviceId}`).emit(
            'execute-type',
            {
                key: data.key,
                modifier: data.modifier || null
            }
        );
    });

    // ADMIN DISCONNECTION
    socket.on('disconnect', () => {

        stopWatching(socket);

        console.log(
            `Admin disconnected: ${socket.id}`
        );
    });
});

// ==========================================
// 11. START SERVER
// ==========================================

saveDevices();

server.listen(PORT, () => {

    console.log('');
    console.log('====================================');
    console.log(' FUNCTION REMOTE SUPPORT V0.03');
    console.log('====================================');
    console.log(` Cloud server running on port ${PORT}`);
    console.log(' Device registry initialized');
    console.log(' Individual device routing enabled');
    console.log(' Remote control authorization enabled');
    console.log('====================================');
    console.log('');
});
