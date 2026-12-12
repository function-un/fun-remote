
const { spawn } = require('child_process');
const path = require('path');

let helper = null;
let isReady = false;
let outputBuffer = '';
let escapeCallback = null;

function start(onEscape) {
    if (helper && !helper.killed) {
        return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
        const executable = path.join(__dirname, 'input-guard.exe');

        escapeCallback = onEscape;

        helper = spawn(executable, [], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe']
        });

        let settled = false;

        const timeout = setTimeout(() => {
            if (!settled) {
                settled = true;
                stop();
                reject(new Error('Input guard startup timed out.'));
            }
        }, 5000);

        helper.stdout.setEncoding('utf8');

        helper.stdout.on('data', data => {
            outputBuffer += data;

            const lines = outputBuffer.split(/\r?\n/);
            outputBuffer = lines.pop() || '';

            for (const line of lines) {
                const message = line.trim();

                if (message === 'READY') {
                    isReady = true;

                    if (!settled) {
                        settled = true;
                        clearTimeout(timeout);
                        resolve();
                    }
                }

                if (message === 'ESC') {
                    if (typeof escapeCallback === 'function') {
                        escapeCallback();
                    }
                }
            }
        });

        helper.stderr.on('data', data => {
            console.error('[Input Guard]', data.toString());
        });

        helper.on('error', error => {
            isReady = false;

            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(error);
            }
        });

        helper.on('exit', (code, signal) => {
            isReady = false;
            helper = null;

            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error(
                    `Input guard exited before READY. Code: ${code}`
                ));
            }

            console.log(
                `[Input Guard] Exited. Code: ${code}, Signal: ${signal}`
            );
        });
    });
}

function setEnabled(enabled) {
    if (!helper || !isReady || !helper.stdin.writable) {
        return false;
    }

    helper.stdin.write(enabled ? 'ON\n' : 'OFF\n');
    return true;
}

function stop() {
    if (!helper) return;

    isReady = false;

    try {
        if (helper.stdin.writable) {
            helper.stdin.write('QUIT\n');
            helper.stdin.end();
        }
    } catch (error) {
        console.error('[Input Guard] Shutdown error:', error.message);
    }
}

module.exports = {
    start,
    setEnabled,
    stop
};
