"""Exercise the actual HTTPS gateway and compiled Node client with temporary identities."""
import asyncio
import importlib.util
import json
import os
import ssl
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("gateway", ROOT / "ops/codex-test/https-gateway.py")
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    async def test_authenticated_health_and_sync(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for role, ext in (("server", "serverAuth"), ("client-ca", "clientAuth")):
                subprocess.run([os.environ.get("OPENSSL", "openssl"), "req", "-x509", "-newkey", "rsa:2048",
                                "-nodes", "-days", "1", "-subj", "/CN=" + role, "-addext", "subjectAltName=IP:127.0.0.1",
                                "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "extendedKeyUsage=" + ext,
                                "-keyout", role + ".key", "-out", role + ".crt"], cwd=tmp, check=True,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            openssl = os.environ.get("OPENSSL", "openssl")
            def issue(*args):
                subprocess.run([openssl, *args], cwd=tmp, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            issue("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=fixture",
                  "-keyout", "client.key", "-out", "client.csr")
            (folder / "client.ext").write_text("extendedKeyUsage=clientAuth\nbasicConstraints=CA:FALSE\n")
            issue("x509", "-req", "-in", "client.csr", "-CA", "client-ca.crt", "-CAkey", "client-ca.key",
                  "-CAcreateserial", "-extfile", "client.ext", "-out", "client.crt", "-days", "1")
            seen = []
            async def supervisor(reader, writer):
                head = (await reader.readuntil(b"\r\n\r\n")).decode().splitlines()
                seen.append(head[0])
                size = int(head[1].split(":")[1])
                body = await reader.readexactly(size)
                data = {"events": []} if body else {"environment": "test"}
                if body:
                    self.assertEqual(json.loads(body)["instruction"], "核对计时")
                raw = json.dumps(data).encode()
                writer.write(f"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {len(raw)}\r\n\r\n".encode() + raw)
                await writer.drain()
                writer.close()

            upstream = await asyncio.start_server(supervisor, "127.0.0.1", 0)
            async def connect_local(_):
                return await asyncio.open_connection("127.0.0.1", upstream.sockets[0].getsockname()[1])

            with patch.object(gateway, "CERTS", folder), patch.object(asyncio, "open_unix_connection", connect_local, create=True):
                server = await gateway.listen("127.0.0.1", 0)
                async with upstream, server:
                    port = server.sockets[0].getsockname()[1]
                    env = dict(os.environ, FAMILA_CODEX_TEST_URL=f"https://127.0.0.1:{port}",
                               FAMILA_CODEX_TEST_SOCKET="", FAMILA_CODEX_TEST_CA_FILE=str(folder / "server.crt"),
                               FAMILA_CODEX_TEST_CERT_FILE=str(folder / "client.crt"),
                               FAMILA_CODEX_TEST_KEY_FILE=str(folder / "client.key"))
                    script = """
const assert = require('node:assert/strict')
const {codexEndpoint, requestCodex} = require('./dist/runtime/tasks/codexTransport')
;(async () => {
  const ep = codexEndpoint()
  assert.equal((await requestCodex(ep)).environment, 'test')
  assert.deepEqual(await requestCodex(ep, {instruction:'核对计时'}), {events:[]})
  await assert.rejects(requestCodex({...ep, cert:undefined, key:undefined}))
  await assert.rejects(requestCodex({...ep, ca:ep.cert}))
  assert.throws(() => codexEndpoint({FAMILA_CODEX_TEST_URL:'http://localhost'}))
})().catch(e => {console.error(e.message); process.exitCode = 1})
"""
                    proc = await asyncio.create_subprocess_exec("node", "-e", script, cwd=ROOT, env=env)
                    self.assertEqual(await asyncio.wait_for(proc.wait(), 20), 0)
            self.assertEqual(seen, ["GET /health HTTP/1.1", "POST /sync HTTP/1.1"])


if __name__ == "__main__":
    unittest.main()
