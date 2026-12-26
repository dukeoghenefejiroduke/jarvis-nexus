#!/usr/bin/env python3
"""
V.I.S.I.O.N. Mindscape — W.I.Z.E.Y. Desktop Companion Bridge Daemon
Uses only Python 3 stdlib (zero pip installs) to connect over RFC 6455 WebSocket
to `/ws/bridge`, report live workstation telemetry, and handle allowlisted,
confirm-gated desktop actions without arbitrary shell execution.
"""

import base64
import hashlib
import json
import os
import platform
import shutil
import socket
import ssl
import struct
import sys
import time
from urllib.parse import urlparse


ALLOWED_CAPABILITIES = ["status", "battery", "disk_status"]


def read_workstation_telemetry() -> dict:
    usage = shutil.disk_usage(os.path.expanduser("~"))
    free_gb = round(usage.free / (1024 ** 3), 2)
    total_gb = round(usage.total / (1024 ** 3), 2)
    return {
        "hostname": platform.node(),
        "os": platform.system(),
        "release": platform.release(),
        "disk_free_gb": free_gb,
        "disk_total_gb": total_gb,
        "online": True,
    }


def handle_bridge_command(action: str) -> dict:
    clean = (action or "").strip().lower()
    if clean in ("status", "battery", "disk_status"):
        return {
            "ok": True,
            "status": "success",
            "message": "Desktop workstation telemetry captured cleanly.",
            "data": read_workstation_telemetry(),
        }
    if clean in ("turn_on", "turn_off", "wake_display", "dim_display"):
        return {
            "ok": False,
            "status": "unsupported",
            "verified_readback": False,
            "message": f"Desktop display action '{clean}' is not implemented on this host. No action was executed.",
            "data": read_workstation_telemetry(),
        }
    return {
        "ok": False,
        "status": "error",
        "verified_readback": False,
        "message": f"Rejected unsupported or unallowlisted desktop action '{clean}'.",
    }


def send_masked_ws_frame(sock: socket.socket, opcode: int, payload: bytes) -> None:
    mask = os.urandom(4)
    header = bytearray([0x80 | (opcode & 0x0F)])
    n = len(payload)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack("!Q", n))
    header.extend(mask)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    sock.sendall(bytes(header) + masked)


def recv_exact(sock: socket.socket, count: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < count:
        chunk = sock.recv(count - len(chunks))
        if not chunk:
            raise ConnectionError("WebSocket stream closed")
        chunks.extend(chunk)
    return bytes(chunks)


def recv_ws_frame(sock: socket.socket) -> tuple[int, bytes]:
    b0, b1 = recv_exact(sock, 2)
    opcode = b0 & 0x0F
    masked = (b1 & 0x80) != 0
    length = b1 & 0x7F
    if length == 126:
        (length,) = struct.unpack("!H", recv_exact(sock, 2))
    elif length == 127:
        (length,) = struct.unpack("!Q", recv_exact(sock, 8))
    if length > 1024 * 1024:
        raise ValueError("WebSocket frame exceeds 1MB safety cap")
    mask = recv_exact(sock, 4) if masked else b""
    payload = recv_exact(sock, length)
    if masked:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return opcode, payload


def connect_and_run(ws_url: str, device_id: str, token: str | None) -> None:
    parsed = urlparse(ws_url)
    secure = parsed.scheme in ("wss", "https")
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (443 if secure else 3000)
    path = parsed.path or "/ws/bridge"
    if parsed.query:
        path = f"{path}?{parsed.query}"

    raw_sock = socket.create_connection((host, port), timeout=15)
    sock = (
        ssl.create_default_context().wrap_socket(raw_sock, server_hostname=host)
        if secure
        else raw_sock
    )
    with sock:
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        lines = [
            f"GET {path} HTTP/1.1",
            f"Host: {host}:{port}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {ws_key}",
            "Sec-WebSocket-Version: 13",
        ]
        if token:
            lines.append(f"Authorization: Bearer {token}")
        lines.extend(["", ""])
        sock.sendall("\r\n".join(lines).encode("utf-8"))

        buf = bytearray()
        while b"\r\n\r\n" not in buf and len(buf) < 8192:
            chunk = sock.recv(1024)
            if not chunk:
                raise ConnectionError("Handshake closed")
            buf.extend(chunk)
        if not buf.startswith(b"HTTP/1.1 101"):
            raise ConnectionError(f"WebSocket upgrade rejected: {buf[:120]!r}")

        owner_id = os.environ.get("VISION_BRIDGE_OWNER_ID", "").strip()
        reg_payload = {
            "type": "register",
            "device_id": device_id,
            "label": f"Desktop Workstation ({platform.node()})",
            "platform": platform.system().lower(),
            "device_type": "desktop_workstation",
            "capabilities": ALLOWED_CAPABILITIES,
            "permission_tier": "confirm_required",
            "permission_granted": True,
            "bridge_type": "python_desktop_daemon",
        }
        if owner_id:
            reg_payload["owner_id"] = owner_id
        reg_msg = json.dumps(reg_payload).encode("utf-8")
        send_masked_ws_frame(sock, 0x1, reg_msg)

        sock.settimeout(30.0)
        last_heartbeat = time.time()
        while True:
            if time.time() - last_heartbeat >= 15.0:
                hb = json.dumps(
                    {
                        "type": "heartbeat",
                        "device_id": device_id,
                        "telemetry": read_workstation_telemetry(),
                    }
                ).encode("utf-8")
                send_masked_ws_frame(sock, 0x1, hb)
                last_heartbeat = time.time()

            try:
                opcode, payload = recv_ws_frame(sock)
            except socket.timeout:
                continue

            if opcode == 0x8:
                break
            if opcode == 0x9:
                send_masked_ws_frame(sock, 0xA, payload)
                continue
            if opcode == 0x1:
                msg = json.loads(payload.decode("utf-8"))
                msg_type = str(msg.get("type", "")).lower()
                if msg_type in ("command", "device_command"):
                    req_id = str(msg.get("request_id", ""))
                    action = str(msg.get("action") or msg.get("command") or "status")
                    result = handle_bridge_command(action)
                    ack = json.dumps(
                        {
                            "type": "ack",
                            "request_id": req_id,
                            "device_id": device_id,
                            "action": action,
                            **result,
                        }
                    ).encode("utf-8")
                    send_masked_ws_frame(sock, 0x1, ack)


def main() -> int:
    ws_url = os.environ.get("VISION_BRIDGE_WS_URL", "ws://127.0.0.1:3000/ws/bridge")
    device_id = os.environ.get("VISION_BRIDGE_DEVICE_ID", "desktop_workstation")
    token = os.environ.get("VISION_BRIDGE_TOKEN", "").strip() or None
    print(f"[W.I.Z.E.Y.] Desktop companion targeting {ws_url} as '{device_id}'")
    while True:
        try:
            connect_and_run(ws_url, device_id, token)
        except KeyboardInterrupt:
            return 0
        except Exception as exc:
            print(f"[W.I.Z.E.Y.] Bridge reconnect in 5s ({exc})", file=sys.stderr)
            time.sleep(5)


if __name__ == "__main__":
    sys.exit(main())
