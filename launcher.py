"""SteamIO graphical launcher (tkinter, stdlib only).

Double-click this file on Windows (launcher.pyw) to open a small control
window: Start / Stop the server, open the browser, enable auto-start,
open the data folder. No terminal needed.
"""

import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

BASE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("STEAMIO_PORT", "8737"))
URL = "http://127.0.0.1:%d" % PORT
SERVER = os.path.join(BASE, "server", "app.py")

process = None


def server_running():
    try:
        with urllib.request.urlopen(URL + "/api/status", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def start_server():
    global process
    if server_running():
        return True, "already running"
    if process and process.poll() is None:
        return True, "already running (local)"
    kwargs = {}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen(
        [sys.executable, SERVER, "--no-browser", "--port", str(PORT)],
        cwd=BASE, **kwargs)
    for _ in range(40):
        if server_running():
            return True, "started"
        time.sleep(0.25)
    return server_running(), "waiting"


def stop_server():
    global process
    if process and process.poll() is None:
        process.terminate()
        process = None
        return True
    return False


def autostart_path():
    startup = os.path.join(
        os.environ.get("APPDATA", ""),
        "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
    if not os.path.isdir(startup):
        return None
    return os.path.join(startup, "SteamIO.bat")


def autostart_enabled():
    p = autostart_path()
    return bool(p and os.path.isfile(p))


def set_autostart(enable):
    p = autostart_path()
    if not p:
        return False
    if enable:
        pyw = os.path.join(BASE, "launcher.pyw")
        target = pyw if os.path.isfile(pyw) else os.path.join(BASE, "launcher.py")
        with open(p, "w", encoding="utf-8") as f:
            f.write('@echo off\r\nstart "" pythonw.exe "%s"\r\n' % target)
    elif os.path.isfile(p):
        os.remove(p)
    return True


def gui():
    import tkinter as tk
    from tkinter import font as tkfont

    root = tk.Tk()
    root.title("SteamIO")
    root.geometry("420x330")
    root.resizable(False, False)
    root.configure(bg="#0e1218")

    default_font = tkfont.nametofont("TkDefaultFont")
    default_font.configure(size=10)

    tk.Label(root, text="SteamIO", font=("Segoe UI", 20, "bold"),
             fg="#4cc2ff", bg="#0e1218").pack(pady=(18, 2))
    tk.Label(root, text="Steam data, price tracking & player statistics",
             fg="#8fa0b8", bg="#0e1218").pack()

    status_var = tk.StringVar(value="Checking server…")
    tk.Label(root, textvariable=status_var, fg="#fbbf24",
             bg="#0e1218", font=("Segoe UI", 11, "bold")).pack(pady=12)

    row = tk.Frame(root, bg="#0e1218")
    row.pack(pady=4)

    def refresh_status():
        if server_running():
            status_var.set("●  Server is running — " + URL)
            status_lbl.configure(fg="#34d399")
            start_btn.configure(state="disabled")
        else:
            status_var.set("○  Server is stopped")
            status_lbl.configure(fg="#8fa0b8")
            start_btn.configure(state="normal")
        auto_var.set("Start with Windows: ON" if autostart_enabled()
                     else "Start with Windows: off")
        root.after(3000, refresh_status)

    def do_start():
        status_var.set("Starting…")
        status_lbl.configure(fg="#fbbf24")
        start_btn.configure(state="disabled")
        def work():
            ok, msg = start_server()
            root.after(0, lambda: (status_var.set(
                "●  Server is running — " + URL) if ok else
                status_var.set("✖  Failed to start: " + msg)))
            root.after(0, lambda: status_lbl.configure(
                fg="#34d399" if ok else "#f87171"))
            if ok:
                root.after(0, open_browser)
        threading.Thread(target=work, daemon=True).start()

    def do_stop():
        stop_server()
        status_var.set("○  Server stopped")
        status_lbl.configure(fg="#8fa0b8")
        start_btn.configure(state="normal")

    def open_browser(_=None):
        webbrowser.open(URL)

    def open_data(_=None):
        p = os.path.join(BASE, "data")
        os.makedirs(p, exist_ok=True)
        if os.name == "nt":
            os.startfile(p)  # noqa: S606
        elif sys.platform == "darwin":
            subprocess.Popen(["open", p])
        else:
            subprocess.Popen(["xdg-open", p])

    def toggle_auto():
        try:
            set_autostart(not autostart_enabled())
        except Exception:
            pass

    def mk(parent, text, cmd, color="#4cc2ff"):
        b = tk.Button(parent, text=text, command=cmd, width=16,
                      bg="#182131", fg=color, activebackground="#1e293b",
                      activeforeground="#ffffff", relief="flat",
                      font=("Segoe UI", 10, "bold"), pady=6, cursor="hand2")
        return b

    status_lbl = tk.Label(root, textvariable=status_var, fg="#fbbf24",
                          bg="#0e1218", font=("Segoe UI", 11, "bold"))
    status_lbl.pack_forget()

    tk.Label(root, textvariable=status_var, fg="#fbbf24", bg="#0e1218",
             font=("Segoe UI", 11, "bold")).pack(pady=10)
    start_btn = mk(row, "▶  Start server", do_start)
    start_btn.pack(side="left", padx=5)
    mk(row, "■  Stop", do_stop, "#f87171").pack(side="left", padx=5)
    mk(row, "🌐  Open app", open_browser).pack(side="left", padx=5)

    row2 = tk.Frame(root, bg="#0e1218")
    row2.pack(pady=6)
    mk(row2, "📁  Open data folder", open_data).pack(side="left", padx=5)
    auto_var = tk.StringVar()
    auto_btn = tk.Button(row2, textvariable=auto_var, width=22,
                         bg="#182131", fg="#8fa0b8", relief="flat",
                         font=("Segoe UI", 10), pady=6, cursor="hand2",
                         command=toggle_auto)
    auto_btn.pack(side="left", padx=5)

    tk.Label(root, text="The app runs in your browser at " + URL,
             fg="#5c6b82", bg="#0e1218").pack(pady=(14, 2))
    tk.Label(root, text="Close this window to keep the app running.",
             fg="#5c6b82", bg="#0e1218").pack()

    refresh_status()
    root.mainloop()


def console_fallback():
    print("SteamIO launcher")
    print("Graphical mode unavailable (tkinter missing) — starting server…")
    ok, msg = start_server()
    print("Server: %s (%s)" % ("running" if ok else "failed", msg))
    if ok:
        webbrowser.open(URL)
    print("Press Ctrl+C to stop.")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        stop_server()


if __name__ == "__main__":
    try:
        gui()
    except ImportError:
        console_fallback()
