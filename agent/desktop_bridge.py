#!/usr/bin/env python3
"""
ULTRON Phase 3 Desktop Automation Bridge (Linux Mint Cinnamon / X11).
Reads a single JSON step payload from stdin and writes a single JSON outcome to stdout.
Never executes shell commands; enforces hardcoded app allowlist, restricted-window blocks,
and PyAutoGUI failsafe (moving cursor to top-left corner (0,0) aborts).
"""

import base64
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time

ALLOWED_APPS = {
    "firefox": ["/usr/bin/firefox"],
    "chromium": ["/usr/bin/chromium", "/usr/bin/chromium-browser"],
    "vscode": ["/usr/bin/code"],
    "code": ["/usr/bin/code"],
    "libreoffice": ["/usr/bin/libreoffice"],
    "file_manager": ["/usr/bin/nemo", "/usr/bin/nautilus", "/usr/bin/thunar"],
    "nemo": ["/usr/bin/nemo"],
    "nautilus": ["/usr/bin/nautilus"],
}

RESTRICTED_WINDOW_PATTERNS = [
    re.compile(p, re.IGNORECASE)
    for p in [
        r"\bterminal\b",
        r"\bkonsole\b",
        r"\bxterm\b",
        r"\bkitty\b",
        r"\balacritty\b",
        r"\bterminator\b",
        r"\bbitwarden\b",
        r"\bkeepass\b",
        r"\b1password\b",
        r"\.env(\.local|\.production)?",
        r"\bpasscode\b",
        r"\bpassword\b",
        r"\bbank\b",
        r"\bcredential",
        r"\bsecret",
    ]
]

BLOCKED_HOTKEY_PATTERNS = [
    re.compile(p, re.IGNORECASE)
    for p in [
        r"ctrl\+alt\+t",
        r"alt\+f2",
        r"ctrl\+alt\+del",
        r"ctrl\+alt\+f\d+",
        r"\bsuper\b",
        r"\bmeta\b",
    ]
]


def is_restricted_window(title: str) -> bool:
    return any(pat.search(title or "") for pat in RESTRICTED_WINDOW_PATTERNS)


def get_active_window_title() -> str:
    # Prefer Xlib directly (zero subprocess overhead, works on X11)
    try:
        from Xlib import display, X

        d = display.Display()
        root = d.screen().root
        net_active = d.intern_atom("_NET_ACTIVE_WINDOW")
        prop = root.get_full_property(net_active, X.AnyPropertyType)
        if prop and prop.value:
            win_id = prop.value[0]
            if win_id:
                win = d.create_resource_object("window", win_id)
                net_name = d.intern_atom("_NET_WM_NAME")
                name_prop = win.get_full_property(net_name, X.AnyPropertyType)
                if name_prop and name_prop.value:
                    val = name_prop.value
                    return val.decode("utf-8", errors="replace") if isinstance(val, bytes) else str(val)
                wm_name = win.get_wm_name()
                if wm_name:
                    return str(wm_name)
    except Exception:
        pass
    return ""


def list_windows() -> list[dict]:
    wmctrl = shutil.which("wmctrl")
    if not wmctrl:
        return []
    try:
        proc = subprocess.run(
            [wmctrl, "-l"],
            capture_output=True,
            text=True,
            timeout=5,
            shell=False,
        )
        if proc.returncode != 0:
            return []
        windows = []
        for line in proc.stdout.splitlines():
            parts = line.split(None, 3)
            if len(parts) >= 4:
                title = parts[3].strip()
                windows.append(
                    {
                        "id": parts[0],
                        "desktop": parts[1],
                        "host": parts[2],
                        "title": "[REDACTED_WINDOW]" if is_restricted_window(title) else title,
                        "restricted": is_restricted_window(title),
                    }
                )
        return windows
    except Exception:
        return []


def capture_jpeg_data_url() -> tuple[str | None, str | None]:
    try:
        from PIL import Image
    except ImportError:
        return None, f"MISSING_DEPENDENCY:Pillow (install: {sys.executable} -m pip install pillow)"

    img = None
    try:
        import pyautogui  # type: ignore

        pyautogui.FAILSAFE = True
        img = pyautogui.screenshot()
    except ImportError:
        try:
            from PIL import ImageGrab

            img = ImageGrab.grab()
        except Exception as exc:
            return None, f"SCREENSHOT_UNAVAILABLE:{exc}"
    except Exception as exc:
        return None, f"SCREENSHOT_FAILED:{exc}"

    if img is None:
        return None, "SCREENSHOT_EMPTY"

    try:
        max_w = 960
        if img.width > max_w:
            ratio = max_w / float(img.width)
            img = img.resize((max_w, max(1, int(img.height * ratio))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="JPEG", quality=55, optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        data_url = f"data:image/jpeg;base64,{b64}"
        if len(data_url) > 340_000:
            return None, "SCREENSHOT_EXCEEDS_MAX_SIZE"
        return data_url, None
    except Exception as exc:
        return None, f"SCREENSHOT_ENCODE_FAILED:{exc}"


def screen_hash() -> str | None:
    data_url, _ = capture_jpeg_data_url()
    if not data_url:
        return None
    return hashlib.sha256(data_url.encode("ascii")).hexdigest()


def require_pyautogui():
    try:
        import pyautogui  # type: ignore

        pyautogui.FAILSAFE = True
        pyautogui.PAUSE = 0.05
        return pyautogui, None
    except ImportError:
        return None, {
            "ok": False,
            "verified": False,
            "code": "MISSING_DEPENDENCY",
            "dependency": "pyautogui",
            "reason": f"Python module 'pyautogui' is not installed in {sys.executable}. Run: {sys.executable} -m pip install pyautogui",
        }


def resolve_allowed_app_binary(app_id: str) -> str | None:
    candidates = ALLOWED_APPS.get(app_id.strip().lower(), [])
    for candidate in candidates:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def main() -> int:
    try:
        raw = sys.stdin.read()
        req = json.loads(raw or "{}")
    except Exception as exc:
        print(json.dumps({"ok": False, "verified": False, "reason": f"INVALID_JSON:{exc}"}))
        return 1

    step = req.get("step") or {}
    kind = str(step.get("kind") or "")
    allow_screenshots = bool(req.get("allowScreenshots", True))

    active_title = get_active_window_title()

    if kind == "desktop.get_active_window":
        restricted = is_restricted_window(active_title)
        safe_title = "[REDACTED_RESTRICTED_WINDOW]" if restricted else active_title
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": bool(active_title),
                    "reason": f"Active window: {safe_title}" if active_title else "No active window detected.",
                    "activeWindow": safe_title,
                    "restricted": restricted,
                }
            )
        )
        return 0

    if kind == "desktop.list_windows":
        wins = list_windows()
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": True,
                    "reason": f"Listed {len(wins)} window(s).",
                    "windows": wins,
                }
            )
        )
        return 0

    if kind == "desktop.screenshot":
        if not allow_screenshots:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "verified": False,
                        "screenshotRefused": True,
                        "refusalReason": "Screenshots disabled in local agent config.",
                        "reason": "SCREENSHOTS_DISABLED_BY_POLICY",
                    }
                )
            )
            return 0
        if not active_title or not active_title.strip():
            print(
                json.dumps(
                    {
                        "ok": False,
                        "verified": False,
                        "screenshotRefused": True,
                        "refusalReason": "Refused screenshot because active window title is unavailable.",
                        "reason": "WINDOW_TITLE_UNAVAILABLE_REFUSED",
                    }
                )
            )
            return 0
        if is_restricted_window(active_title):
            print(
                json.dumps(
                    {
                        "ok": False,
                        "verified": False,
                        "screenshotRefused": True,
                        "refusalReason": "Refused screenshot while restricted window is focused.",
                        "reason": "RESTRICTED_WINDOW_SCREENSHOT_BLOCKED",
                    }
                )
            )
            return 0
        data_url, err = capture_jpeg_data_url()
        if not data_url:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "verified": False,
                        "screenshotRefused": True,
                        "refusalReason": err,
                        "reason": err or "SCREENSHOT_FAILED",
                    }
                )
            )
            return 0
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": True,
                    "reason": "Captured bounded desktop JPEG screenshot.",
                    "screenshotDataUrl": data_url,
                }
            )
        )
        return 0

    if kind == "desktop.wait":
        wait_ms = max(0, min(5000, int(step.get("waitMs") or 1000)))
        time.sleep(wait_ms / 1000.0)
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": True,
                    "reason": f"Waited {wait_ms}ms.",
                }
            )
        )
        return 0

    if kind in ("desktop.launch_app", "desktop.launch_allowed_app"):
        app_id = str(step.get("appId") or "").strip().lower()
        if app_id not in ALLOWED_APPS:
            print(json.dumps({"ok": False, "verified": False, "reason": "APP_NOT_ALLOWLISTED"}))
            return 0
        binary = resolve_allowed_app_binary(app_id)
        if not binary:
            print(json.dumps({"ok": False, "verified": False, "reason": f"APP_BINARY_NOT_FOUND:{app_id}"}))
            return 0
        proc = subprocess.Popen(
            [binary],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            shell=False,
        )
        time.sleep(0.8)
        alive = proc.poll() is None
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": alive or bool(get_active_window_title()),
                    "reason": f"Launched allowlisted app '{app_id}' (pid={proc.pid}).",
                }
            )
        )
        return 0

    if kind == "desktop.focus_window":
        target_title = str(step.get("windowTitle") or "").strip()
        if not target_title or is_restricted_window(target_title):
            print(json.dumps({"ok": False, "verified": False, "reason": "RESTRICTED_OR_EMPTY_WINDOW"}))
            return 0
        wmctrl = shutil.which("wmctrl")
        if not wmctrl:
            print(json.dumps({"ok": False, "verified": False, "reason": "MISSING_DEPENDENCY:wmctrl"}))
            return 0
        subprocess.run([wmctrl, "-a", target_title], capture_output=True, timeout=5, shell=False)
        time.sleep(0.3)
        now_title = get_active_window_title()
        matched = target_title.lower() in now_title.lower()
        print(
            json.dumps(
                {
                    "ok": matched,
                    "verified": matched,
                    "reason": f"Focused window '{now_title}'." if matched else f"Window '{target_title}' did not gain focus.",
                }
            )
        )
        return 0

    # All GUI input actions enforce restricted-window check + policy checks before PyAutoGUI
    if is_restricted_window(active_title):
        print(json.dumps({"ok": False, "verified": False, "reason": "RESTRICTED_WINDOW_BLOCKED"}))
        return 0

    if kind == "desktop.hotkey":
        combo = str(step.get("keyCombo") or "").strip().lower()
        if not combo or any(pat.search(combo) for pat in BLOCKED_HOTKEY_PATTERNS):
            print(json.dumps({"ok": False, "verified": False, "reason": "BLOCKED_HOTKEY"}))
            return 0

    pyautogui, dep_err = require_pyautogui()
    if dep_err:
        print(json.dumps(dep_err))
        return 0

    if kind in ("desktop.click", "desktop.double_click"):
        x = step.get("x")
        y = step.get("y")
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or x < 0 or y < 0 or x > 7680 or y > 4320:
            print(json.dumps({"ok": False, "verified": False, "reason": "INVALID_COORDINATES"}))
            return 0
        before_hash = screen_hash()
        if kind == "desktop.double_click":
            pyautogui.doubleClick(int(x), int(y))
        else:
            pyautogui.click(int(x), int(y))
        time.sleep(0.25)
        after_hash = screen_hash()
        changed = bool(before_hash and after_hash and before_hash != after_hash)
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": changed,
                    "reason": "Desktop click changed screen state." if changed else "Click executed; screen pixels unchanged.",
                }
            )
        )
        return 0

    if kind in ("desktop.type", "desktop.type_text"):
        text = step.get("text")
        if not isinstance(text, str) or not text:
            print(json.dumps({"ok": False, "verified": False, "reason": "MISSING_TEXT"}))
            return 0
        before_hash = screen_hash()
        pyautogui.write(text, interval=0.02)
        time.sleep(0.2)
        after_hash = screen_hash()
        changed = bool(before_hash and after_hash and before_hash != after_hash)
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": changed,
                    "reason": "Typed text verified via screen update." if changed else "Typed text; screen update unverified.",
                }
            )
        )
        return 0

    if kind == "desktop.hotkey":
        combo = str(step.get("keyCombo") or "").strip().lower()
        if not combo or any(pat.search(combo) for pat in BLOCKED_HOTKEY_PATTERNS):
            print(json.dumps({"ok": False, "verified": False, "reason": "BLOCKED_HOTKEY"}))
            return 0
        keys = [k.strip() for k in combo.split("+") if k.strip()]
        before_hash = screen_hash()
        pyautogui.hotkey(*keys)
        time.sleep(0.25)
        after_hash = screen_hash()
        changed = bool(before_hash and after_hash and before_hash != after_hash)
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": changed,
                    "reason": "Hotkey changed screen state." if changed else "Hotkey sent; screen state unchanged.",
                }
            )
        )
        return 0

    if kind == "desktop.scroll":
        amount = max(1, min(10, int(step.get("scrollAmount") or 3)))
        clicks = amount if step.get("scrollDirection") == "up" else -amount
        before_hash = screen_hash()
        pyautogui.scroll(clicks)
        time.sleep(0.2)
        after_hash = screen_hash()
        changed = bool(before_hash and after_hash and before_hash != after_hash)
        print(
            json.dumps(
                {
                    "ok": True,
                    "verified": changed,
                    "reason": "Scroll changed screen state." if changed else "Scroll sent; screen state unchanged.",
                }
            )
        )
        return 0

    print(json.dumps({"ok": False, "verified": False, "reason": f"UNSUPPORTED_DESKTOP_ACTION:{kind}"}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
