#!/usr/bin/env python3
"""
ULTRON Phase 3 Global X11 Emergency Stop Hotkey Listener (Ctrl + Alt + Shift + X).
Runs unprivileged under the logged-in X11 user session using python3-xlib.
Emits JSON lines on stdout when triggered or when X11 display is unavailable.
"""

import json
import os
import signal
import sys


def main() -> int:
    signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

    if not os.environ.get("DISPLAY"):
        print(json.dumps({"event": "hotkey_unavailable", "reason": "DISPLAY_NOT_SET"}), flush=True)
        return 1

    try:
        from Xlib import X, XK, display, error

        d = display.Display()
        root = d.screen().root
        keysym = XK.string_to_keysym("x")
        keycode = d.keysym_to_keycode(keysym)
        if not keycode:
            print(json.dumps({"event": "hotkey_unavailable", "reason": "KEYCODE_NOT_FOUND"}), flush=True)
            return 1

        catch = error.CatchError(error.BadAccess)
        base_mask = X.ControlMask | X.Mod1Mask | X.ShiftMask
        # Grab across LockMask / Mod2Mask (CapsLock / NumLock) combinations
        for extra in (0, X.LockMask, X.Mod2Mask, X.LockMask | X.Mod2Mask):
            root.grab_key(
                keycode,
                base_mask | extra,
                True,
                X.GrabModeAsync,
                X.GrabModeAsync,
                onerror=catch,
            )
        d.sync()
        if catch.get_error() is not None:
            print(
                json.dumps(
                    {
                        "event": "hotkey_unavailable",
                        "reason": "X11_GRAB_FAILED_BAD_ACCESS",
                    }
                ),
                flush=True,
            )
            return 1

        print(
            json.dumps({"event": "hotkey_ready", "combo": "Ctrl+Alt+Shift+X"}),
            flush=True,
        )

        while True:
            ev = d.next_event()
            if ev.type == X.KeyPress:
                print(
                    json.dumps(
                        {
                            "event": "emergency_stop",
                            "combo": "Ctrl+Alt+Shift+X",
                            "reason": "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X",
                        }
                    ),
                    flush=True,
                )
    except Exception as exc:
        print(
            json.dumps({"event": "hotkey_unavailable", "reason": str(exc)[:160]}),
            flush=True,
        )
        return 1


if __name__ == "__main__":
    sys.exit(main())
