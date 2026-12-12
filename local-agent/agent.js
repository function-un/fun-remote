
const {
    app,
    powerSaveBlocker,
    BrowserWindow,
    screen,
    globalShortcut
} = require('electron');

const inputGuard = require('./input-guard');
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

const CLOUD_SERVER_URL = 'https://fun-remote.onrender.com';

// Paste your NEW rotated enrollment token here.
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
let isScreenBlanked = false;

let blankScreenWindows = [];
let escapeShortcutRegistered = false;

// ==========================================
// 4. ESCAPE KEY HANDLER
// ==========================================

function handleEscapeKey() {
    if (!isScreenBlanked) return;

    console.log('Local ESC pressed. Restoring desktop.');

    // Restore the desktop only.
    // Do not stop streaming or disconnect the agent.
    restoreScreen();
}

// ==========================================
// 5. BLANK SCREEN
// ==========================================

function blankScreen() {
    if (isScreenBlanked || isQuitting) {
        return;
    }

    isScreenBlanked = true;

    const displays = screen.getAllDisplays();

    try {
        // Register ESC while the overlay is active.
        // This allows the student to restore the desktop
        // even if another window has keyboard focus.
        if (!escapeShortcutRegistered) {
            escapeShortcutRegistered = globalShortcut.register(
                'Escape',
                handleEscapeKey
            );

            if (!escapeShortcutRegistered) {
                console.error(
                    'Global ESC registration failed. ' +
                    'The overlay keyboard handler will remain available.'
                );
            }
        }

        displays.forEach(display => {
            //const bounds = display.bounds;

            const bounds = display.bounds;
            const fullBounds = display.bounds;

            const window = new BrowserWindow({
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,

                frame: false,

                // Fullscreen kiosk overlay.
                fullscreen: true,
                kiosk: true,

                fullscreenable: true,
                resizable: false,
                movable: false,
                minimizable: false,
                maximizable: false,
                closable: false,

                // Required for local ESC handling.
                focusable: true,

                alwaysOnTop: true,
                skipTaskbar: true,
                autoHideMenuBar: true,

                backgroundColor: '#000000',

                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true
                }
            });

            blankScreenWindows.push(window);
            // Allow teacher-controlled mouse clicks to pass through the overlay.
            window.setIgnoreMouseEvents(true);

// Keep the privacy overlay visible to the student,
// but exclude it from screen captures.
          if (process.platform === 'win32') {
            window.setContentProtection(true);
          }

          window.setMenuBarVisibility(false);

            // Keep the overlay above normal windows and the taskbar.
            window.setAlwaysOnTop(true, 'screen-saver');

            window.setVisibleOnAllWorkspaces(true, {
                visibleOnFullScreen: true
            });

            // Catch ESC at Electron's native input level.
            window.webContents.on(
                'before-input-event',
                (event, input) => {
                    if (
                        input.type === 'keyDown' &&
                        input.key === 'Escape'
                    ) {
                        event.preventDefault();
                        handleEscapeKey();
                    }
                }
            );

            window.on('closed', () => {
                blankScreenWindows =
                    blankScreenWindows.filter(item => item !== window);
            });

            const page = `
                <!DOCTYPE html>
                <html lang="en">
                <head>
                    <meta charset="UTF-8">

                    <meta name="viewport"
                          content="width=device-width, initial-scale=1.0">

                    <title>Function Remote Support</title>

                    <style>
                        * {
                            box-sizing: border-box;
                        }

                        html,
                        body {
                            margin: 0;
                            padding: 0;
                            width: 100%;
                            height: 100%;
                            overflow: hidden;
                            background: #000000;
                            color: #ffffff;
                            font-family: Arial, sans-serif;
                        }

                        body {
                            display: flex;
                            align-items: center;
                            justify-content: center;
                            text-align: center;
                        }

                        .message {
                            padding: 30px;
                            max-width: 600px;
                        }

                        h1 {
                            font-size: 28px;
                            margin-bottom: 15px;
                        }

                        p {
                            color: #aaaaaa;
                            font-size: 16px;
                            line-height: 1.6;
                        }

                        .hint {
                            margin-top: 30px;
                            color: #ffffff;
                            font-size: 14px;
                        }

                        .key {
                            display: inline-block;
                            padding: 8px 18px;
                            margin-top: 10px;
                            border: 1px solid #555555;
                            border-radius: 6px;
                            color: #ffffff;
                            font-weight: bold;
                            letter-spacing: 1px;
                        }
                    </style>
                </head>

                <body>
                    <div class="message">
                        <h1>Screen Temporarily Paused</h1>

                        <p>
                            Your screen is temporarily covered
                            during a remote support session.
                        </p>

                        <p class="hint">
                            Press ESC to restore your screen.
                        </p>

                        <div class="key">ESC</div>
                    </div>
                </body>
                </html>
            `;

            window.loadURL(
                'data:text/html;charset=utf-8,' +
                encodeURIComponent(page)
            );

            window.once('ready-to-show', () => {
    if (window.isDestroyed() || !isScreenBlanked) {
        return;
    }

    // Position the overlay over the entire monitor.
    window.setBounds(fullBounds);

    // Show without activating fullscreen first.
    window.show();

    // Apply kiosk mode and reinforce full monitor coverage.
    window.setKiosk(true);
    window.setFullScreen(true);

    window.setBounds(fullBounds);

    window.setAlwaysOnTop(true, 'screen-saver');

    window.focus();
});
        });

        console.log(
            'Blank screen activated across',
            displays.length,
            'display(s).'
        );

    } catch (error) {
        console.error('Blank screen error:', error.message);
        restoreScreen();
    }
}

// ==========================================
// 6. RESTORE SCREEN

// ==========================================

function restoreScreen() {
    // Always release physical input first.
    inputGuard.setEnabled(false);

    isScreenBlanked = false;

    const windows = [...blankScreenWindows];

    blankScreenWindows = [];

    // Keep the rest of your existing function unchanged.

    windows.forEach(window => {
        if (!window.isDestroyed()) {
            window.destroy();
        }
    });

    if (escapeShortcutRegistered) {
        globalShortcut.unregister('Escape');
        escapeShortcutRegistered = false;
    }

    console.log('Student desktop restored.');
}

// Start the native helper without activating input blocking.
inputGuard.start(() => {
    console.log('[Input Guard] ESC pressed. Restoring screen.');
    restoreScreen();
}).catch(error => {
    console.error('[Input Guard] Startup failed:', error.message);
});

// ==========================================
// 7. KEEP AWAKE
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
// 8. SCREEN CAPTURE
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
// 9. START AND STOP STREAMING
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

    restoreScreen();

    console.log('Screen streaming stopped.');
}

// ==========================================
// 10. REMOTE MOUSE CONTROL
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
// 11. REMOTE KEYBOARD CONTROL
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
// 12. SOCKET CONNECTION
// ==========================================

function connectToCloud() {
    if (isQuitting) return;

    if (
        !ENROLLMENT_TOKEN ||
        ENROLLMENT_TOKEN === 'PASTE_YOUR_NEW_ENROLLMENT_TOKEN_HERE'
    ) {
        console.error('Set your new enrollment token in agent.js first.');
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

    socket.on('connect_error', error => {
        console.error('Cloud connection error:', error.message);
    });

    socket.on('stream-start', () => {
        startStreaming();
    });

    socket.on('stream-stop', () => {
        stopStreaming();
    });

    // ADMIN: BLANK SCREEN
socket.on('blank-screen', () => {
    console.log('Admin requested blank screen.');

    blankScreen();

    // Do not activate the native input guard yet.
    // Remote-input authorization and recovery need validation first.
});

    // ADMIN: SCREEN ON
    socket.on('screen-on', () => {
        console.log('Admin requested screen restoration.');
        restoreScreen();
    });

    socket.on('set-keep-awake', data => {
        if (!data || typeof data.enabled !== 'boolean') return;

        setKeepAwake(data.enabled);
    });

    socket.on('control-enabled', () => {
        isControlEnabled = true;
        console.log('Remote control enabled.');
    });

    socket.on('control-disabled', () => {
        isControlEnabled = false;
        console.log('Remote control disabled.');
    });

    socket.on('execute-click', data => {
        executeClick(data);
    });

    socket.on('execute-type', data => {
        executeType(data);
    });

    socket.on('disconnect', reason => {
        console.log('Cloud disconnected:', reason);

        stopStreaming();

        isControlEnabled = false;
        setKeepAwake(false);

        restoreScreen();
    });
}

// ==========================================
// 13. APPLICATION STARTUP
// ==========================================

app.whenReady().then(() => {
    console.log('Function Remote Support agent starting...');
    console.log('Device:', DEVICE_NAME);
    console.log('Device ID:', DEVICE_ID);

    connectToCloud();
});

// ==========================================
// 14. CLEAN SHUTDOWN
// ==========================================

function shutdownAgent() {
    if (isQuitting) return;

    isQuitting = true;

    stopStreaming();
    restoreScreen();
    inputGuard.setEnabled(false);


    setKeepAwake(false);

    isControlEnabled = false;

    globalShortcut.unregisterAll();
    escapeShortcutRegistered = false;

    if (socket) {
        socket.removeAllListeners();
        socket.disconnect();
        socket = null;
    }

    console.log('Function Remote Support agent stopped.');
}

app.on('before-quit', shutdownAgent);

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
});

process.on('SIGINT', () => {
    shutdownAgent();
    app.quit();
});

process.on('SIGTERM', () => {
    shutdownAgent();
    app.quit();
});
