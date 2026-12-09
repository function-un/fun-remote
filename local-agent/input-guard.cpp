
#include <windows.h>
#include <iostream>
#include <string>
#include <thread>

static HHOOK keyboardHook = nullptr;
static HHOOK mouseHook = nullptr;

static volatile LONG guardEnabled = 0;
static DWORD mainThreadId = 0;

#define WM_GUARD_ESCAPE (WM_APP + 10)

LRESULT CALLBACK KeyboardProc(int code, WPARAM wParam, LPARAM lParam) {
    if (code == HC_ACTION && InterlockedCompareExchange(&guardEnabled, 0, 0)) {

        KBDLLHOOKSTRUCT* key =
            reinterpret_cast<KBDLLHOOKSTRUCT*>(lParam);

        // Always allow injected keyboard events.
        if (!(key->flags & LLKHF_INJECTED)) {

            // ESC is always allowed and immediately disables the guard.
            if (key->vkCode == VK_ESCAPE &&
                (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN)) {

                InterlockedExchange(&guardEnabled, 0);

                PostThreadMessage(
                    mainThreadId,
                    WM_GUARD_ESCAPE,
                    0,
                    0
                );

                return CallNextHookEx(keyboardHook, code, wParam, lParam);
            }

            // Block other physical keyboard input.
            return 1;
        }
    }

    return CallNextHookEx(keyboardHook, code, wParam, lParam);
}

LRESULT CALLBACK MouseProc(int code, WPARAM wParam, LPARAM lParam) {
    if (code == HC_ACTION && InterlockedCompareExchange(&guardEnabled, 0, 0)) {

        MSLLHOOKSTRUCT* mouse =
            reinterpret_cast<MSLLHOOKSTRUCT*>(lParam);

        // Allow injected mouse events from the remote-control agent.
        if (!(mouse->flags & LLMHF_INJECTED)) {
            return 1;
        }
    }

    return CallNextHookEx(mouseHook, code, wParam, lParam);
}

int main() {
    mainThreadId = GetCurrentThreadId();

    // Ensure the Windows message queue exists before the reader starts.
    MSG message;
    PeekMessage(&message, nullptr, 0, 0, PM_NOREMOVE);

    keyboardHook = SetWindowsHookEx(
        WH_KEYBOARD_LL,
        KeyboardProc,
        GetModuleHandle(nullptr),
        0
    );

    mouseHook = SetWindowsHookEx(
        WH_MOUSE_LL,
        MouseProc,
        GetModuleHandle(nullptr),
        0
    );

    if (!keyboardHook || !mouseHook) {
        std::cout << "ERROR:HOOK_INSTALL_FAILED" << std::endl;

        if (keyboardHook) UnhookWindowsHookEx(keyboardHook);
        if (mouseHook) UnhookWindowsHookEx(mouseHook);

        return 1;
    }

    std::thread commandReader([]() {
        std::string command;

        while (std::getline(std::cin, command)) {
            if (command == "ON") {
                InterlockedExchange(&guardEnabled, 1);
            }
            else if (command == "OFF") {
                InterlockedExchange(&guardEnabled, 0);
            }
            else if (command == "QUIT") {
                InterlockedExchange(&guardEnabled, 0);
                PostThreadMessage(mainThreadId, WM_QUIT, 0, 0);
                return;
            }
        }

        // If the parent closes its pipe, release the guard.
        InterlockedExchange(&guardEnabled, 0);
        PostThreadMessage(mainThreadId, WM_QUIT, 0, 0);
    });

    std::cout << "READY" << std::endl;

    while (GetMessage(&message, nullptr, 0, 0) > 0) {
        if (message.message == WM_GUARD_ESCAPE) {
            std::cout << "ESC" << std::endl;
            continue;
        }

        TranslateMessage(&message);
        DispatchMessage(&message);
    }

    InterlockedExchange(&guardEnabled, 0);

    if (keyboardHook) UnhookWindowsHookEx(keyboardHook);
    if (mouseHook) UnhookWindowsHookEx(mouseHook);

    if (commandReader.joinable()) {
        commandReader.join();
    }

    return 0;
}
