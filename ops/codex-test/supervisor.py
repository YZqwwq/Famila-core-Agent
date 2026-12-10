"""Test-only Unix socket broker. Executable, account, isolation and result schema are fixed."""
import asyncio
import fcntl
import grp
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import sqlite3
import stat
import time

WORK = Path("/srv/famila-codex-test/work")
STATE = Path("/var/lib/famila-supervisor")
PACKAGE = "/opt/famila-codex/0.174.0/npm/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl"
CODEX = PACKAGE + "/bin/codex"
HELPER = "/usr/local/sbin/famila-codex-test-work"
SCHEMA = "/opt/famila-codex-test/result.schema.json"
SOCKET = "/run/famila-codex-test/control.sock"
ID = re.compile(r"codex-[a-f0-9]{64}")
TERMINAL = {"completed", "cancelled", "failed"}


def setting(name, default, minimum, maximum):
    value = int(os.environ.get("FAMILA_CODEX_" + name, default))
    if not minimum <= value <= maximum:
        raise ValueError(name)
    return value


def clean(value, limit):
    if not isinstance(value, str):
        raise ValueError("Invalid text")
    if re.search(r"(?i)(bearer\s+\S+|sk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY|(?:api[_-]?key|token|secret|password|密码)\s*[=:]|postgres(?:ql)?://[^/\s]+@)", value):
        return "内容含疑似凭据，已省略"
    return "".join(c for c in value if c.isprintable() or c == "\n")[:limit]


def artifact(root, name):
    parts = PurePosixPath(name).parts
    if not parts or len(name) > 180 or name.startswith("/") or not re.fullmatch(r"[\w ./()-]+", name) or ".." in parts or any(p.startswith(".") for p in parts):
        raise ValueError("Invalid artifact path")
    # Walk directory descriptors; a concurrent symlink replacement cannot escape the task.
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in parts[:-1]:
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        leaf = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        try:
            info = os.fstat(leaf)
            if not stat.S_ISREG(info.st_mode) or info.st_size == 0:
                raise ValueError("Artifact missing or empty")
            if name.lower().endswith(".md"):
                if info.st_size > 65536:
                    raise ValueError("Markdown too large")
                with os.fdopen(os.dup(leaf), "rb") as stream:
                    raw = stream.read(65537)
                if len(raw) > 65536:
                    raise ValueError("Markdown too large")
                body = clean(raw.decode("utf-8-sig"), 65536).strip()
                if not body:
                    raise ValueError("Empty Markdown")
                title = next((line[2:].strip() for line in body.splitlines() if line.startswith("# ")), "调研文档")
                return {"title": title[:120] or "调研文档", "markdown": body}
        finally:
            os.close(leaf)
    finally:
        os.close(fd)


def finish(root, result):
    summary = clean(result["summary"], 500).strip()
    if not summary:
        raise ValueError("Missing summary")
    if result["outcome"] == "needs_permission":
        permission = result["permission"]
        details = {k: clean(permission[k], 160).strip() for k in ("action", "target", "reason")}
        if not all(details.values()):
            raise ValueError("Missing permission details")
        details.update(requestId=root.name + "-approval", runEnded=True)
        return "waiting_confirmation", json.dumps(details, ensure_ascii=False)
    if result["outcome"] == "incomplete":
        return "failed", summary
    names = result["artifacts"]
    if result["outcome"] != "delivered" or not isinstance(names, list) or not 1 <= len(names) <= 5:
        raise ValueError("Expected at least one deliverable")
    if sum(name.lower().endswith(".md") for name in names) > 2:
        raise ValueError("Too many Markdown documents")
    documents = [doc for name in names if (doc := artifact(root, name))]
    result = {"summary": summary, "artifacts": names}
    if documents:
        result.update(summary=summary[:200], documents=documents)
    return "completed", json.dumps(result, ensure_ascii=False)


def unit(job):
    return "famila-test-" + job + ".service"


async def control(*args):
    proc = await asyncio.create_subprocess_exec("systemctl", *args, stdout=asyncio.subprocess.DEVNULL,
                                                stderr=asyncio.subprocess.DEVNULL)
    return await proc.wait()


def launch(job, deadline):
    directory = str(WORK / job)
    return ["systemd-run", "--unit=" + unit(job), "--wait", "--pipe", "--collect", "--quiet",
            "--service-type=exec", "-p", "User=famila-codex", "-p", "Group=famila-codex",
            "-p", "WorkingDirectory=" + directory, "-p", "KillMode=control-group",
            "-p", "BindsTo=famila-codex-test.service", "-p", "After=famila-codex-test.service",
            "-p", "TimeoutStopSec=2", "-p", f"RuntimeMaxSec={deadline}",
            "-p", "ProtectSystem=strict", "-p", "ProtectHome=yes", "-p", "PrivateTmp=yes", "-p", "PrivatePIDs=yes",
            "-p", "NoNewPrivileges=yes", "-p", "UMask=0077", "-p", "CPUQuota=100%",
            "-p", "MemoryMax=2G", "-p", "TasksMax=128", "-p", "LimitFSIZE=128M",
            "-p", "TemporaryFileSystem=" + str(WORK) + ":ro", "-p", "BindPaths=" + directory,
            "-p", "ReadWritePaths=/var/lib/famila-codex/.codex",
            "-p", "InaccessiblePaths=/srv/famila/agent /etc/famila-mobile /var/lib/postgresql /var/lib/famila-migration /var/lib/famila-supervisor",
            "-p", "IPAddressDeny=127.0.0.1/32 ::1/128 169.254.0.0/16",
            "--", CODEX, "-a", "never", "-c", 'web_search="live"', "exec", "--ephemeral",
            "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "workspace-write",
            "--json", "--output-schema", SCHEMA, "-"]


async def make_snapshot(job, cancel, timeout):
    snap = await asyncio.create_subprocess_exec(HELPER, "snapshot", job, start_new_session=True,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    done = asyncio.create_task(snap.communicate())
    stop = asyncio.create_task(cancel.wait())
    try:
        await asyncio.wait([done, stop], timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        if not done.done():
            try:
                os.killpg(snap.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        output, _ = await done
        if cancel.is_set():
            return None
        match = re.fullmatch(rb"snapshot=(\d+T\d+)\s*", output)
        if snap.returncode == -signal.SIGKILL:
            raise TimeoutError("Snapshot exceeded deadline")
        if snap.returncode or not match:
            raise ValueError("Snapshot failed")
        return match[1].decode()
    finally:
        stop.cancel()
        await asyncio.gather(stop, return_exceptions=True)


class Supervisor:
    def __init__(self):
        self.db = sqlite3.connect(STATE / "codex-receipts.sqlite")
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, digest TEXT NOT NULL, state TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS events(id TEXT, revision INTEGER, status TEXT, summary TEXT,
                                             PRIMARY KEY(id,revision));
        """)
        self.active = {}
        self.limit = setting("CONCURRENCY", 1, 1, 4)
        self.deadline = setting("TIMEOUT_SECONDS", 900, 5, 7200)
        self.heartbeat = setting("HEARTBEAT_SECONDS", 60, 5, 3600)
        self.stall = setting("STALL_SECONDS", 120, 5, 3600)

    def event(self, job, state, text):
        with self.db:
            self.db.execute("UPDATE jobs SET state=? WHERE id=?", (state, job))
            self.db.execute("INSERT INTO events SELECT ?,COALESCE(MAX(revision),0)+1,?,? FROM events WHERE id=?",
                            (job, state, text, job))

    async def recover(self):
        for (job,) in self.db.execute("SELECT id FROM jobs WHERE state='running'").fetchall():
            await control("stop", unit(job))
            self.event(job, "failed", "监管器重启，旧执行已结束，未重跑可能已写入的任务。")

    def sync(self, req):
        job, instruction, after, stop = (req[k] for k in ("id", "instruction", "after", "stop"))
        if not ID.fullmatch(job) or not isinstance(instruction, str) or not 0 < len(instruction) <= 4000:
            raise ValueError("Invalid job")
        if type(after) is not int or after < 0 or type(stop) is not bool:
            raise ValueError("Invalid cursor")
        digest = hashlib.sha256(instruction.encode()).hexdigest()
        if after and not self.db.execute("SELECT 1 FROM jobs WHERE id=?", (job,)).fetchone():
            # Loss of a durable receipt store must never replay a file-writing operation.
            raise ValueError("Missing receipt history")
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO jobs VALUES (?,?,'queued')", (job, digest))
        saved, state = self.db.execute("SELECT digest,state FROM jobs WHERE id=?", (job,)).fetchone()
        if digest != saved:
            raise ValueError("Job conflict")
        if stop and state not in TERMINAL:
            if job in self.active:
                self.active[job].set()
            else:
                self.event(job, "cancelled", "法弥拉已停止任务，无在途执行。")
        elif state == "queued" and len(self.active) < self.limit:
            cancel = asyncio.Event()
            self.active[job] = cancel
            self.event(job, "running", "执行器已领取任务，正在准备快照。")
            asyncio.create_task(self.run(job, instruction, cancel))
        rows = self.db.execute("SELECT revision,status,summary FROM events WHERE id=? AND revision>? ORDER BY revision LIMIT 12",
                               (job, after))
        events = []
        for revision, status, summary in rows:
            event = {"revision": revision, "status": status, "summary": summary}
            if status == "completed":
                result = json.loads(summary)
                if "documents" in result:
                    event["documents"] = result.pop("documents")
                    event["summary"] = result["summary"]
            events.append(event)
        return {"events": events}

    async def run(self, job, instruction, cancel):
        proc = None
        lock = None
        expires = time.monotonic() + self.deadline
        try:
            directory = STATE / "snapshots" / job
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            lock = (directory / "execution.lock").open("a")
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            snapshot = await make_snapshot(job, cancel, self.deadline)
            if cancel.is_set():
                self.event(job, "cancelled", "准备期间已取消，未启动 Codex。")
                return
            self.event(job, "running", f"快照 {snapshot} 已保存，正在启动 Codex。")
            remaining = int(expires - time.monotonic())
            if remaining < 1:
                raise TimeoutError("Snapshot exhausted deadline")
            proc = await asyncio.create_subprocess_exec(*launch(job, remaining),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL, limit=4*1024*1024)
            prompt = ("在本任务目录交付至少一份文件。长调研使用结构化 Markdown，含一级标题、章节与来源，摘要不超过200字。按结果 schema 输出；artifacts 是相对路径列表。"
                      "权限不足时停止，outcome=needs_permission，permission 写明动作、对象与原因。\n任务：")
            proc.stdin.write((prompt + instruction).encode())
            proc.stdin.close()
            state, summary = await self.monitor(job, proc, cancel, expires)
        except TimeoutError:
            state, summary = "failed", "达到任务硬期限，任务已中止。"
        except Exception:
            state, summary = "failed", "快照、执行或产物核验失败；未取得可验证的完成回执。"
        finally:
            if proc is not None and proc.returncode is None:
                await control("stop", unit(job))
                if proc.returncode is None:
                    proc.kill()
                await proc.wait()
            if lock is not None:
                lock.close()
            self.active.pop(job, None)
        if cancel.is_set():
            state, summary = "cancelled", "任务已停止，无在途执行。"
        self.event(job, state, summary)

    async def monitor(self, job, proc, cancel, expires):
        started = time.monotonic()
        next_report = started + self.heartbeat
        command_since = {}
        warned = False
        final = None
        turn_ok = False
        io_last = None
        progress = started
        # Keep every lifecycle event, not tool bodies, secrets, prompts or model reasoning.
        audit = STATE / (job + ".jsonl")
        async def exit_after_eof():
            # A process may close its output before it exits. Continue to watch
            # cancellation and the deadline until the launcher actually stops.
            await proc.wait()
            return None

        with audit.open("a") as log:
            read = asyncio.create_task(proc.stdout.readline())
            stopped = asyncio.create_task(cancel.wait())
            try:
                while True:
                    await asyncio.wait([read, stopped], timeout=1, return_when=asyncio.FIRST_COMPLETED)
                    now = time.monotonic()
                    if cancel.is_set() or now >= expires:
                        # A stop can race StartTransientUnit registration. Retry until the launcher exits.
                        while proc.returncode is None:
                            await control("stop", unit(job))
                            await asyncio.sleep(.1)
                        if cancel.is_set():
                            return "cancelled", "已停止 Codex 任务进程组。"
                        return "failed", "达到任务硬期限，执行已终止。"
                    if read.done():
                        line = read.result()
                        if line is None:
                            break
                        if not line:
                            read = asyncio.create_task(exit_after_eof())
                            continue
                        read = asyncio.create_task(proc.stdout.readline())
                        try:
                            data = json.loads(line)
                        except (ValueError, UnicodeError):
                            continue
                        kind = data.get("type", "")
                        item = data.get("item") or {}
                        typ = item.get("type", "")
                        if kind == "turn.completed":
                            turn_ok = True
                        if kind == "item.completed" and typ == "agent_message":
                            final = item.get("text")
                        if typ == "command_execution":
                            key = item.get("id")
                            if kind == "item.started":
                                command_since[key] = now
                            elif kind == "item.completed":
                                command_since.pop(key, None)
                        progress = now
                        log.write(json.dumps({"time": int(time.time()), "event": clean(kind, 80), "item": clean(typ, 80)})+"\n")
                        log.flush()
                    if command_since:
                        io = activity(job)
                        if io != io_last:
                            progress, io_last = now, io
                    stale = bool(command_since and now-progress >= self.stall)
                    if stale != warned or now >= next_report:
                        if stale and not warned:
                            text = "命令仍在途，窗口内未观察到输出或资源进展；原因未知。"
                        elif stale:
                            text = "上次停滞提醒后仍在观察命令。"
                        elif warned:
                            text = "已重新观察到命令进展或结束事件。"
                        elif command_since:
                            text = "命令仍在执行。"
                        else:
                            text = "执行器仍在运行，等待下一条 Codex 事件。"
                        self.event(job, "running", f"已运行 {int(now-started)} 秒。"+text)
                        warned, next_report = stale, now+self.heartbeat
            finally:
                for task in (read, stopped):
                    task.cancel()
                await asyncio.gather(read, stopped, return_exceptions=True)
        code = await proc.wait()
        if cancel.is_set():
            return "cancelled", "任务已退出，停止请求已确认。"
        if code and time.monotonic() >= expires - 1:
            return "failed", "达到任务硬期限，执行已终止。"
        if code or not turn_ok or not final:
            return "failed", f"Codex 已退出（退出码 {code}），未取得完整成功回执。"
        return finish(WORK / job, json.loads(final))


def activity(job):
    group = Path("/sys/fs/cgroup/system.slice") / unit(job)
    # Measure child processes, not Codex itself. CPU of the supervisor or a model
    # stream says nothing about whether an outstanding shell command is stuck.
    try:
        pids = set(map(int, (group / "cgroup.procs").read_text().split()))
    except OSError:
        return None
    samples = []
    for pid in sorted(pids):
        try:
            proc = Path("/proc") / str(pid)
            fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
            if int(fields[1]) not in pids:
                continue
            counters = dict(line.split(": ") for line in (proc / "io").read_text().splitlines())
            samples.append((pid, fields[11], fields[12], counters["rchar"], counters["wchar"]))
        except (OSError, KeyError, IndexError, ValueError):
            continue
    return samples


async def main():
    supervisor = Supervisor()
    await supervisor.recover()

    async def handle(reader, writer):
        code, result = 400, {}
        try:
            header = (await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 3)).decode("ascii")
            first, *lines = header.split("\r\n")
            if first == "GET /health HTTP/1.1":
                code, result = 200, {"environment": "test", "active": len(supervisor.active)}
            elif first == "POST /sync HTTP/1.1":
                headers = dict(line.lower().split(":", 1) for line in lines if line)
                size = int(headers["content-length"])
                if not 0 < size <= 32768:
                    raise ValueError("Invalid body")
                req = json.loads(await asyncio.wait_for(reader.readexactly(size), 3))
                result = supervisor.sync(req)
                code = 200
        except (KeyError, TypeError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            pass
        finally:
            body = json.dumps(result, ensure_ascii=False).encode()
            writer.write(f"HTTP/1.1 {code} Response\r\nConnection: close\r\nContent-Length: {len(body)}\r\n\r\n".encode()+body)
            writer.close()
    server = await asyncio.start_unix_server(handle, path=SOCKET)
    os.chown(SOCKET, 0, grp.getgrnam("ubuntu").gr_gid)
    os.chmod(SOCKET, 0o660)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
