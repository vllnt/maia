export const PTY_RUNNER = String.raw`
import json, os, pty, re, select, signal, time

argv = json.loads(os.environ["MAIA_PTY_ARGV"])
answer = os.environ["MAIA_PTY_ANSWER"]
controlling = os.environ.get("MAIA_PTY_CONTROLLING") != "0"
deadline = time.time() + 60


def spawn():
    if controlling:
        return pty.fork()
    master, slave = pty.openpty()
    pid = os.fork()
    if pid == 0:
        os.setsid()
        for descriptor in (0, 1, 2):
            os.dup2(slave, descriptor)
        os.close(master)
        os.close(slave)
        return 0, None
    os.close(slave)
    return pid, master


pid, master = spawn()
if pid == 0:
    os.execvpe(argv[0], argv, os.environ)

output = b""
answered = False
while time.time() < deadline:
    ready, _, _ = select.select([master], [], [], 0.2)
    if not ready:
        continue
    try:
        chunk = os.read(master, 4096)
    except OSError:
        break
    if not chunk:
        break
    output += chunk
    found = re.search(rb"Type YES (\S+) to confirm", output)
    if found and not answered and answer != "none":
        answered = True
        phrase = b"YES " if answer == "confirm" else b"yes "
        os.write(master, phrase + found.group(1) + b"\n")

if time.time() >= deadline:
    os.kill(pid, signal.SIGKILL)
_, status = os.waitpid(pid, 0)
print(json.dumps({
    "answered": answered,
    "exitCode": os.waitstatus_to_exitcode(status),
    "output": output.decode("utf-8", "replace"),
}))
`;
