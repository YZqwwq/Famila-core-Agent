"""Mutually authenticated test ingress. The supervisor owns task execution."""
import asyncio
import os
import ssl
from pathlib import Path

SOCKET = "/run/famila-codex-test/control.sock"
CERTS = Path("/etc/famila-codex-https")


async def forward(reader, writer):
    upstream = None
    status = 400
    try:
        headers = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 4)
        first, *fields = headers.decode("ascii").split("\r\n")
        if first not in ("GET /health HTTP/1.1", "POST /sync HTTP/1.1"):
            return
        lengths = []
        for line in filter(None, fields):
            name, value = line.split(":", 1)
            if name.lower() == "transfer-encoding":
                return
            if name.lower() == "content-length":
                lengths.append(int(value.strip()))
        if len(lengths) > 1:
            return
        size = lengths[0] if lengths else 0
        if not (0 <= size <= 32768) or (size > 0) != first.startswith("POST"):
            return
        body = await asyncio.wait_for(reader.readexactly(size), 4)
        status = 502
        remote, upstream = await asyncio.wait_for(asyncio.open_unix_connection(SOCKET), 2)
        upstream.write(f"{first}\r\nContent-Length: {size}\r\n\r\n".encode() + body)
        await upstream.drain()
        # The private supervisor closes each connection after one response.
        async def response():
            total = 0
            while chunk := await remote.read(8192):
                total += len(chunk)
                if total > 384 * 1024 + 1024:
                    raise ValueError("response too large")
                writer.write(chunk)
                await writer.drain()
        status = None
        await asyncio.wait_for(response(), 5)
    except (OSError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        pass
    finally:
        if upstream:
            upstream.close()
        if status:
            writer.write(f"HTTP/1.1 {status} Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode())
        writer.close()


async def listen(host, port):
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(CERTS / "server.crt", CERTS / "server.key")
    tls.verify_mode = ssl.CERT_REQUIRED
    tls.load_verify_locations(cafile=str(CERTS / "client-ca.crt"))
    return await asyncio.start_server(forward, host, port, ssl=tls, ssl_handshake_timeout=4, limit=8192)


async def main():
    server = await listen("0.0.0.0", int(os.getenv("FAMILA_CODEX_HTTPS_PORT", "18443")))
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
