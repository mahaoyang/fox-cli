#!/usr/bin/env python3
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_winsize(fd, rows, cols):
    rows = max(2, int(rows or 24))
    cols = max(10, int(cols or 80))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main():
    spec = json.loads(os.environ.get("FOX_PTY_SPEC", "{}"))
    argv = spec.get("argv") or []
    if not argv:
        sys.stderr.write("Missing argv in FOX_PTY_SPEC\n")
        sys.exit(2)
    cwd = spec.get("cwd") or os.getcwd()
    rows = int(spec.get("rows") or 30)
    cols = int(spec.get("cols") or 120)
    env = dict(os.environ)
    env.pop("FOX_PTY_SPEC", None)
    for key in spec.get("unsetEnv") or []:
        env.pop(key, None)
    for key, value in (spec.get("env") or {}).items():
        if value is not None:
            env[key] = str(value)
    env.setdefault("TERM", "xterm-256color")
    env.setdefault("COLORTERM", "truecolor")

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        os.setsid()
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except OSError:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        try:
            os.chdir(cwd)
        except OSError:
            pass
        os.execvpe(argv[0], argv, env)
        os._exit(127)

    os.close(slave_fd)
    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    os.set_blocking(master_fd, False)
    os.set_blocking(stdin_fd, False)

    stdin_buf = b""
    stdin_open = True
    exit_code = 0

    def terminate_child():
        try:
            os.killpg(pid, signal.SIGTERM)
        except OSError:
            pass

    signal.signal(signal.SIGTERM, lambda *_: terminate_child())

    try:
        while True:
            rlist = [master_fd]
            if stdin_open:
                rlist.append(stdin_fd)
            try:
                readable, _, _ = select.select(rlist, [], [], 0.1)
            except (InterruptedError, ValueError):
                continue

            if master_fd in readable:
                try:
                    chunk = os.read(master_fd, 16384)
                except OSError:
                    chunk = b""
                if not chunk:
                    break
                view = memoryview(chunk)
                written = 0
                while written < len(chunk):
                    try:
                        n = os.write(stdout_fd, view[written:])
                        if n <= 0:
                            break
                        written += n
                    except BlockingIOError:
                        select.select([], [stdout_fd], [], 0.05)

            if stdin_open and stdin_fd in readable:
                try:
                    incoming = os.read(stdin_fd, 16384)
                except OSError:
                    incoming = b""
                if not incoming:
                    stdin_open = False
                    terminate_child()
                else:
                    stdin_buf += incoming
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        if not line.strip():
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                        except Exception:
                            continue
                        kind = msg.get("type")
                        if kind == "data":
                            raw = base64.b64decode(msg.get("data") or "")
                            if raw:
                                try:
                                    os.write(master_fd, raw)
                                except OSError:
                                    pass
                        elif kind == "resize":
                            try:
                                set_winsize(master_fd, msg.get("rows"), msg.get("cols"))
                                os.killpg(pid, signal.SIGWINCH)
                            except OSError:
                                pass
                        elif kind == "signal":
                            sig_name = msg.get("signal") or "SIGINT"
                            sig = getattr(signal, sig_name, signal.SIGINT)
                            try:
                                os.killpg(pid, sig)
                            except OSError:
                                pass

            done_pid, status = os.waitpid(pid, os.WNOHANG)
            if done_pid == pid:
                if os.WIFEXITED(status):
                    exit_code = os.WEXITSTATUS(status)
                elif os.WIFSIGNALED(status):
                    exit_code = 128 + os.WTERMSIG(status)
                # Drain any remaining buffered output
                while True:
                    try:
                        chunk = os.read(master_fd, 16384)
                        if not chunk:
                            break
                        os.write(stdout_fd, chunk)
                    except OSError:
                        break
                break
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass
        try:
            done_pid, status = os.waitpid(pid, os.WNOHANG)
            if done_pid == 0:
                terminate_child()
                os.waitpid(pid, 0)
        except ChildProcessError:
            pass

    sys.exit(exit_code)


if __name__ == "__main__":
    main()
