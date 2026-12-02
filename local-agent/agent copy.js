
const io = require('socket.io-client');
const robot = require('@jitsi/robotjs');
const jpeg = require('jpeg-js');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ========================================
// 1. CONFIGURATION
// ========================================


const CLOUD_SERVER_URL =
    process.env.FRS_SERVER_URL || 'https://viewonce-c1qp.onrender.com';

const ENROLLMENT_TOKEN = process.env.FRS_ENROLLMENT_TOKEN;

if (!ENROLLMENT_TOKEN) {
    throw new Error('Missing FRS_ENROLLMENT_TOKEN environment variable.');
}

const DEVICE_FILE = path.join(__dirname, 'device.json');

const FRAME_INTERVAL = 200;
const JPEG_QUALITY = 55;
const MAX_FRAME_SIZE = 1024 * 1024;

// ========================================
// 2. PERSISTENT DEVICE IDENTITY
// ========================================

function loadDeviceIdentity() {
    try {
        if (fs.existsSync(DEVICE_FILE)) {
            const saved = JSON.parse(
                fs.readFileSync(DEVICE_FILE, 'utf8')
            );

            if (
                typeof saved.deviceId === 'string' &&
                /^[a-f0-9-]{16,64}$/i.test(saved.deviceId) &&
                typeof saved.deviceName === 'string'
            ) {
                return saved;
            }
        }
    } catch (error) {
        console.error('Device identity error:', error.message);
    }

    const identity = {
        deviceId: crypto.randomUUID(),
        deviceName: os.hostname()
    };

    fs.writeFileSync(
        DEVICE_FILE,
        JSON.stringify(identity, null, 2),
        { mode: 0o600 }
    );

    return identity;
}

const device = loadDeviceIdentity();

console.log('================================');
console.log('FUNCTION REMOTE SUPPORT');
console.log('================================');
console.log('Device:', device.deviceName);
console.log('Device ID:', device.deviceId);

// ========================================
// 3. SCREEN INFORMATION
// ========================================

const screenSize = robot.getScreenSize();

console.log(
    `Resolution: ${screenSize.width}x${screenSize.height}`
);

// ========================================
// 4. SOCKET CONNECTION
// ========================================

const socket = io(CLOUD_SERVER_URL, {
    auth: {
        role: 'host',
        token: ENROLLMENT_TOKEN,
        deviceId: device.deviceId,
        deviceName: device.deviceName
    },

    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 3000,
    reconnectionDelayMax: 15000,
    timeout: 20000
});

let connected = false;
let streaming = false;
let controlEnabled = false;
let captureTimer = null;

// ========================================
// 5. CONNECTION EVENTS
// ========================================

socket.on('connect', () => {
    connected = true;

    console.log('Connected to Function Cloud Server.');
    console.log('Socket ID:', socket.id);

    // Matches the server's device-info event.
    socket.emit('device-info', {
        width: screenSize.width,
        height: screenSize.height
    });
});

socket.on('disconnect', reason => {
    connected = false;
    controlEnabled = false;

    stopStreaming();

    console.log('Cloud connection lost:', reason);
});

socket.on('connect_error', error => {
    console.error('Connection error:', error.message);
});

// ========================================
// 6. SCREEN STREAM CONTROL
// ========================================

socket.on('stream-start', () => {
    if (!connected) return;

    console.log('Teacher started viewing this device.');

    streaming = true;
    startStreaming();
});

socket.on('stream-stop', () => {
    console.log('Teacher stopped viewing this device.');

    stopStreaming();
});

// ========================================
// 7. SCREEN CAPTURE
// ========================================

function captureFrame() {
    const img = robot.screen.capture(
        0,
        0,
        screenSize.width,
        screenSize.height
    );

    const pixelCount = img.width * img.height;

    const rawBuffer = Buffer.allocUnsafe(pixelCount * 4);

    for (let i = 0; i < pixelCount; i++) {
        const source = i * 4;

        rawBuffer[source] = img.image[source + 2];
        rawBuffer[source + 1] = img.image[source + 1];
        rawBuffer[source + 2] = img.image[source];
        rawBuffer[source + 3] = 255;
    }

    const encoded = jpeg.encode(
        {
            data: rawBuffer,
            width: img.width,
            height: img.height
        },
        JPEG_QUALITY
    );

    if (encoded.data.length > MAX_FRAME_SIZE) {
        throw new Error(
            'Frame exceeds maximum transmission size.'
        );
    }

    return encoded.data;
}

// ========================================
// 8. SCREEN STREAMING LOOP
// ========================================

function startStreaming() {
    if (!connected || !streaming || captureTimer) return;

    captureNextFrame();
}

function captureNextFrame() {
    if (!connected || !streaming) {
        stopStreaming();
        return;
    }

    let frame;

    try {
        frame = captureFrame();

        if (connected && streaming) {
            // Binary JPEG Buffer.
            // Server receives screen-data-stream.
            socket.emit('screen-data-stream', frame);
        }
    } catch (error) {
        console.error(
            'Screen capture error:',
            error.message
        );
    }

    if (connected && streaming) {
        captureTimer = setTimeout(() => {
            captureTimer = null;
            captureNextFrame();
        }, FRAME_INTERVAL);
    }
}

function stopStreaming() {
    if (captureTimer) {
        clearTimeout(captureTimer);
        captureTimer = null;
    }

    streaming = false;
}

// ========================================
// 9. REMOTE CONTROL AUTHORIZATION
// ========================================

socket.on('control-enabled', () => {
    controlEnabled = true;

    console.log(
        'Remote control enabled for this session.'
    );
});

socket.on('control-disabled', () => {
    controlEnabled = false;

    console.log('Remote control disabled.');
});

// ========================================
// 10. MOUSE CONTROL
// ========================================

socket.on('execute-click', data => {
    if (!connected || !controlEnabled || !data) return;

    const { x, y } = data;

    if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x >= screenSize.width ||
        y >= screenSize.height
    ) {
        return;
    }

    try {
        robot.moveMouse(x, y);
        robot.mouseClick();
    } catch (error) {
        console.error(
            'Mouse execution error:',
            error.message
        );
    }
});

// ========================================
// 11. KEYBOARD CONTROL
// ========================================

const ALLOWED_KEYS = new Set([
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h',
    'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p',
    'q', 'r', 's', 't', 'u', 'v', 'w', 'x',
    'y', 'z',

    '0', '1', '2', '3', '4', '5',
    '6', '7', '8', '9',

    'enter', 'space', 'tab', 'backspace',
    'delete', 'escape',

    'up', 'down', 'left', 'right',
    'home', 'end', 'pageup', 'pagedown',
    'insert',

    'f1', 'f2', 'f3', 'f4', 'f5', 'f6',
    'f7', 'f8', 'f9', 'f10', 'f11', 'f12',

    'comma', 'period', 'minus', 'equal',
    'bracketleft', 'bracketright', 'slash',
    'semicolon', 'apostrophe', 'backslash'
]);

const ALLOWED_MODIFIERS = new Set([
    'control',
    'shift',
    'alt'
]);

socket.on('execute-type', data => {
    if (!connected || !controlEnabled || !data) return;

    const { key, modifier } = data;

    if (
        typeof key !== 'string' ||
        !ALLOWED_KEYS.has(key)
    ) {
        return;
    }

    if (
        modifier !== null &&
        modifier !== undefined &&
        !ALLOWED_MODIFIERS.has(modifier)
    ) {
        return;
    }

    try {
        if (modifier) {
            robot.keyToggle(modifier, 'down');

            try {
                robot.keyTap(key);
            } finally {
                robot.keyToggle(modifier, 'up');
            }
        } else {
            robot.keyTap(key);
        }
    } catch (error) {
        console.error(
            'Keyboard execution error:',
            error.message
        );
    }
});

// ========================================
// 12. CLEAN SHUTDOWN
// ========================================

function shutdown() {
    console.log('Shutting down local agent...');

    stopStreaming();

    controlEnabled = false;
    connected = false;

    socket.disconnect();

    process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(
    'Function Remote Support agent initialized.'
);
