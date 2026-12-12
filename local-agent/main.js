
const {
    app,
    Tray,
    Menu
} = require('electron');

const fs = require('fs');
const path = require('path');

let tray = null;
let isQuitting = false;
let logFile = null;

app.setAppUserModelId('com.functioninc.remotesupport');

function log(message) {
    const entry = `${new Date().toISOString()} ${message}\n`;

    if (logFile) {
        try {
            fs.appendFileSync(logFile, entry);
        } catch (error) {}
    }

    console.log(message);
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
    app.quit();
} else {

    function createTray() {
        app.getFileIcon(process.execPath, { size: 'small' })
            .then(icon => {
                tray = new Tray(icon);

                tray.setToolTip(
                    'Function Remote Support - Running'
                );

                tray.setContextMenu(Menu.buildFromTemplate([
                    {
                        label: 'Agent Status: Running',
                        enabled: false
                    },
                    {
                        label: 'Exit',
                        click: () => {
                            isQuitting = true;
                            app.quit();
                        }
                    }
                ]));

                log('System tray initialized.');
            })
            .catch(error => {
                log('Tray initialization failed: ' + error.message);
            });
    }

    app.whenReady().then(() => {
        logFile = path.join(
            app.getPath('userData'),
            'startup.log'
        );

        log('Function Remote Support starting.');

        process.on('uncaughtException', error => {
            log('UNCAUGHT ERROR: ' + (error.stack || error.message));
        });

        process.on('unhandledRejection', error => {
            log('UNHANDLED REJECTION: ' + String(error));
        });

        if (process.platform === 'win32') {
            app.setLoginItemSettings({
                openAtLogin: true
            });
        }

        // Create the visible system tray indicator.
        createTray();

        // Set persistent agent storage.
        process.env.FRS_USER_DATA = app.getPath('userData');

        // Start the remote support agent.
        try {
            require('./agent.js');
            log('Agent module loaded successfully.');
        } catch (error) {
            log('AGENT STARTUP FAILED: ' + (error.stack || error.message));
        }
    });

    app.on('before-quit', () => {
        require('./input-guard').stop();
        isQuitting = true;
    });

    app.on('window-all-closed', () => {
        // Keep running in the system tray.
    });
}
