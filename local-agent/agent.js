
const {
    app,
    powerSaveBlocker,
    BrowserWindow,
    screen
} = require('electron');

const io = require('socket.io-client');
const robot = require('@jitsi/robotjs');
const jpeg = require('jpeg-js');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ==========================================
// 1. CONFIGURATION
// ==========================================

const CLOUD_SERVER_URL = 'https://viewonce-c1qp.onrender.com';

const ENROLLMENT_TOKEN = '9a6f30cc2dc7341e3f18307d26e608cf15907a5e0ed4a4f2bde6bb7446b4140a';

const DEVICE_NAME = os.hostname();

const DEVICE_FILE = path.join(
    app.getPath('userData'),
    'device.json'
);

const FRAME_INTERVAL = 250;
const JPEG_QUALITY = 55;

// ==========================================
// 2. DEVICE IDENTITY
// ==========================================

function getDeviceIdentity() {
    try {
        if (fs.existsSync(DEVICE_FILE)) {
            const saved = JSON.parse(
                fs.readFileSync(DEVICE_FILE, 'utf8')
            );

            if (saved.deviceId) {
                return saved.deviceId;
            }
        }
    } catch (error) {
        console.error('Device identity read error:', error.message);
    }

    const deviceId = crypto.randomUUID();

    fs.mkdirSync(path.dirname(DEVICE_FILE), {
        recursive: true
    });

    fs.writeFileSync(
        DEVICE_FILE,
        JSON.stringify({
            deviceId,
            deviceName: DEVICE_NAME
        }, null, 2)
    );

    return deviceId;
}

const DEVICE_ID = getDeviceIdentity();

// ==========================================
// 3. APPLICATION STATE
// ==========================================

let socket = null;
let captureInterval = null;
let keepAwakeBlocker = null;
let isStreaming = false;
let isControlEnabled = false;
let isQuitting = false;

// Screen blanking windows
let blankScreenWindows = [];

// ==========================================
// 4. BLANK SCREEN
// ==========================================

function blankScreen() {
    if (blankScreenWindows.length > 0) {
        blankScreenWindows.forEach(window => {
            if (!window.isDestroyed()) {
                window.focus();
            }
        });
        return;
    }

    const displays = screen.getAllDisplays();

    displays.forEach(display => {
        const bounds = display.bounds;

        const window = new BrowserWindow({
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,

            frame: false,
            fullscreen: true,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            closable: true,

            alwaysOnTop: true,
            skipTaskbar: false,
            autoHideMenuBar: true,
            backgroundColor: '#000000',

            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true
            }
        });

        window.setMenuBarVisibility(false);
        window.setAlwaysOnTop(true, 'screen-saver');

        window.on('closed', () => {
            blankScreenWindows = blankScreenWindows.filter(
                item => item !== window
            );
        });

        // Allow the student to restore the screen using ESC.
        window.webContents.on('before-input-event', (event, input) => {
            if (
                input.type === 'keyDown' &&
                input.key === 'Escape'
            ) {
                event.preventDefault();
                restoreScreen();
            }
        });

        const page = `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Function Remote Support</title>
                <style>
                    * {
                        box-sizing: border-box;
                    }

                    body {
                        margin: 0;
                        width: 100vw;
                        height: 100vh;
                        background: #000;
                        color: #fff;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        font-family: Arial, sans-serif;
                        text-align: center;
                    }

                    .message {
                        padding: 30px;
                    }

                    h1 {
                        font-size: 30px;
                        margin-bottom: 15px;
                    }

                    p {
                        color: #aaa;
                        font-size: 16px;
                        line-height: 1.6;
                    }

                    .hint {
                        margin-top: 35px;
                        color: #777;
                        font-size: 13px;
                    }
                </style>
            </head>
            <body>
                <div class="message">
                    <h1>Please Wait</h1>
                    <p>Window Initializing Available Updates.</p>
                    <p class="hint">Do not turn PC off, so it doesn't crash.</p>
                </div>
            </body>
            </html>
        `;

        window.loadURL(
            'data:text/html;charset=utf-8,' +
            encodeURIComponent(page)
        );

        window.once('ready-to-show', () => {
            if (!window.isDestroyed()) {
                window.show();
                window.focus();
            }
        });

        blankScreenWindows.push(window);
    });

    console.log('Student screen blanked.');
}

// ==========================================
// 5. RESTORE SCREEN
// ==========================================

function restoreScreen() {
    const windows = [...blankScreenWindows];

    blankScreenWindows = [];

    windows.forEach(window => {
        if (!window.isDestroyed()) {
            window.close();
        }
    });

    console.log('Student screen restored.');
}

// ==========================================
// 6. KEEP AWAKE
// ==========================================

function setKeepAwake(enabled) {
    if (enabled) {
        if (
            keepAwakeBlocker !== null &&
            powerSaveBlocker.isStarted(keepAwakeBlocker)
        ) {
            return;
        }

        keepAwakeBlocker = powerSaveBlocker.start(
            'prevent-display-sleep'
        );

        console.log('Keep Awake enabled.');
        return;
    }

    if (
        keepAwakeBlocker !== null &&
        powerSaveBlocker.isStarted(keepAwakeBlocker)
    ) {
        powerSaveBlocker.stop(keepAwakeBlocker);
    }

    keepAwakeBlocker = null;

    console.log('Keep Awake disabled.');
}

// ==========================================
// 7. SCREEN CAPTURE
// ==========================================

function captureScreen() {
    if (!socket?.connected || !isStreaming) return;

    try {
        const screenCapture = robot.screen.capture();

        if (!screenCapture || !screenCapture.image) return;

        const width = screenCapture.width;
        const height = screenCapture.height;

        if (!width || !height) return;

        const source = screenCapture.image;
        const rgba = Buffer.alloc(width * height * 4);

        // RobotJS screen capture uses BGRA pixel data.
        // JPEG encoder expects RGBA.
        for (let i = 0; i < source.length; i += 4) {
            rgba[i] = source[i + 2];
            rgba[i + 1] = source[i + 1];
            rgba[i + 2] = source[i];
            rgba[i + 3] = 255;
        }

        const encoded = jpeg.encode(
            {
                data: rgba,
                width,
                height
            },
            JPEG_QUALITY
        );

        if (!encoded?.data) return;

        socket.emit(
            'screen-data-stream',
            encoded.data
        );

    } catch (error) {
        console.error('Screen capture error:', error.message);
    }
}

// ==========================================
// 8. START AND STOP STREAMING
// ==========================================

function startStreaming() {
    if (isStreaming || !socket?.connected) return;

    isStreaming = true;

    try {
        const screenCapture = robot.screen.capture();

        socket.emit('device-info', {
            width: screenCapture.width,
            height: screenCapture.height
        });
    } catch (error) {
        console.error('Screen information error:', error.message);
    }

    captureInterval = setInterval(
        captureScreen,
        FRAME_INTERVAL
    );

    captureScreen();

    console.log('Screen streaming started.');
}

function stopStreaming() {
    isStreaming = false;

    if (captureInterval) {
        clearInterval(captureInterval);
        captureInterval = null;
    }

    // Never leave the student's screen covered
    // after the viewing session ends.
    restoreScreen();

    console.log('Screen streaming stopped.');
}

// ==========================================
// 9. REMOTE MOUSE CONTROL
// ==========================================

function executeClick(data) {
    if (!isControlEnabled || !data) return;

    const x = Number(data.x);
    const y = Number(data.y);

    if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0
    ) {
        return;
    }

    try {
        robot.moveMouse(x, y);
        robot.mouseClick();
    } catch (error) {
        console.error('Remote click error:', error.message);
    }
}

// ==========================================
// 10. REMOTE KEYBOARD CONTROL
// ==========================================

function executeType(data) {
    if (!isControlEnabled || !data) return;

    if (typeof data.key !== 'string') return;

    const key = data.key.toLowerCase();

    const allowedModifiers = [
        'control',
        'shift',
        'alt'
    ];

    const modifier = allowedModifiers.includes(data.modifier)
        ? data.modifier
        : null;

    try {
        if (modifier) {
            robot.keyTap(key, modifier);
        } else {
            robot.keyTap(key);
        }
    } catch (error) {
        console.error('Remote keyboard error:', error.message);
    }
}

// ==========================================
// 11. SOCKET CONNECTION
// ==========================================

function connectToCloud() {
    if (isQuitting) return;

    if (
        !ENROLLMENT_TOKEN ||
        ENROLLMENT_TOKEN === 'PASTE_YOUR_NEW_ENROLLMENT_TOKEN_HERE'
    ) {
        console.error('Set your enrollment token in agent.js first.');
        return;
    }

    socket = io(CLOUD_SERVER_URL, {
        autoConnect: true,

        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 3000,
        reconnectionDelayMax: 15000,

        auth: {
            role: 'host',
            token: ENROLLMENT_TOKEN,
            deviceId: DEVICE_ID,
            deviceName: DEVICE_NAME
        }
    });

    // --------------------------------------
    // CONNECTED
    // --------------------------------------

    socket.on('connect', () => {
        console.log('Connected to Function Remote Support.');

        try {
            const screenCapture = robot.screen.capture();

            socket.emit('device-info', {
                width: screenCapture.width,
                height: screenCapture.height
            });
        } catch (error) {
            console.error('Device info error:', error.message);
        }
    });

    // --------------------------------------
    // CONNECTION ERROR
    // --------------------------------------

    socket.on('connect_error', error => {
        console.error('Cloud connection error:', error.message);
    });

    // --------------------------------------
    // STREAM START
    // --------------------------------------

    socket.on('stream-start', () => {
        startStreaming();
    });

    // --------------------------------------
    // STREAM STOP
    // --------------------------------------

    socket.on('stream-stop', () => {
        stopStreaming();
    });

    // --------------------------------------
    // BLANK SCREEN
    // --------------------------------------

    socket.on('blank-screen', () => {
        blankScreen();
    });

    // --------------------------------------
    // SCREEN ON
    // --------------------------------------

    socket.on('screen-on', () => {
        restoreScreen();
    });

    // --------------------------------------
    // KEEP AWAKE
    // --------------------------------------

    socket.on('set-keep-awake', data => {
        if (!data || typeof data.enabled !== 'boolean') return;

        setKeepAwake(data.enabled);
    });

    // --------------------------------------
    // REMOTE CONTROL ENABLED
    // --------------------------------------

    socket.on('control-enabled', () => {
        isControlEnabled = true;
        console.log('Remote control enabled.');
    });

    // --------------------------------------
    // REMOTE CONTROL DISABLED
    // --------------------------------------

    socket.on('control-disabled', () => {
        isControlEnabled = false;
        console.log('Remote control disabled.');
    });

    // --------------------------------------
    // REMOTE MOUSE CLICK
    // --------------------------------------

    socket.on('execute-click', data => {
        executeClick(data);
    });

    // --------------------------------------
    // REMOTE KEYBOARD INPUT
    // --------------------------------------

    socket.on('execute-type', data => {
        executeType(data);
    });

    // --------------------------------------
    // DISCONNECTED
    // --------------------------------------

    socket.on('disconnect', reason => {
        console.log('Cloud disconnected:', reason);

        stopStreaming();

        isControlEnabled = false;
        setKeepAwake(false);

        restoreScreen();
    });
}

// ==========================================
// 12. APPLICATION STARTUP
// ==========================================

app.whenReady().then(() => {
    console.log('Function Remote Support agent starting...');
    console.log('Device:', DEVICE_NAME);
    console.log('Device ID:', DEVICE_ID);

    connectToCloud();
});

// ==========================================
// 13. CLEAN SHUTDOWN
// ==========================================

function shutdownAgent() {
    if (isQuitting) return;

    isQuitting = true;

    stopStreaming();
    restoreScreen();

    setKeepAwake(false);

    isControlEnabled = false;

    if (socket) {
        socket.removeAllListeners();
        socket.disconnect();
        socket = null;
    }

    console.log('Function Remote Support agent stopped.');
}

app.on('before-quit', shutdownAgent);

process.on('SIGINT', () => {
    shutdownAgent();
    app.quit();
});

process.on('SIGTERM', () => {
    shutdownAgent();
    app.quit();
});
