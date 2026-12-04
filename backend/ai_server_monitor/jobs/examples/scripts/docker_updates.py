#!/usr/bin/env python3
"""Newer images for the running containers: asks the Docker daemon what the registry has."""

# secret DOCKER_HUB_USER Docker Hub user name (optional, raises the pull rate limit)
# secret DOCKER_HUB_TOKEN Docker Hub access token for that user (optional, raises the limit)
import base64
import http.client
import json
import os
import socket
import sys
from urllib.parse import quote, urlsplit

HUB_HOSTS = ("docker.io", "index.docker.io", "registry-1.docker.io")
CLASSES = ("newer", "limited", "unknown", "local", "current")
DEFAULT_SOCKET = "/var/run/docker.sock"


class UnixConnection(http.client.HTTPConnection):
    """HTTP over the daemon's Unix socket."""

    def __init__(self, path):
        super().__init__("localhost")
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(self.path)


def connection():
    """A connection to the daemon at $DOCKER_HOST: unix:///path, tcp://host:port (plain HTTP),
    none = Docker's default socket."""
    address = os.environ.get("DOCKER_HOST", "").strip() or f"unix://{DEFAULT_SOCKET}"
    parts = urlsplit(address)
    if parts.scheme in ("unix", ""):
        return UnixConnection(parts.path or address)
    if parts.scheme == "https":
        return http.client.HTTPSConnection(parts.netloc)
    return http.client.HTTPConnection(parts.netloc)


def get(path, headers=None):
    conn = connection()
    try:
        conn.request("GET", path, headers=headers or {})
        reply = conn.getresponse()
        return reply.status, reply.read().decode("utf-8", "replace")
    finally:
        conn.close()


def hub_image(image):
    """A Docker Hub image: no registry host in its name, or one of Docker Hub's own."""
    host, slash, _ = image.partition("/")
    if not slash or host in HUB_HOSTS:
        return True
    return not ("." in host or ":" in host or host == "localhost")


def registry_auth(user, token):
    """The value of X-Registry-Auth: base64url of the JSON login, as the Docker CLI hands it
    to the daemon."""
    login = json.dumps({"username": user, "password": token}, separators=(",", ":"))
    return base64.urlsafe_b64encode(login.encode()).decode()


def answer_text(status, body):
    """What the daemon (or a proxy in front of it) said: its message, else the first line."""
    try:
        message = json.loads(body).get("message")
    except (ValueError, AttributeError):
        message = None
    if isinstance(message, str) and message.strip():
        return message.strip().splitlines()[0]
    lines = body.strip().splitlines()
    return lines[0] if lines else f"HTTP {status}"


def digest_of(body):
    try:
        digest = json.loads(body)["Descriptor"]["digest"]
    except (ValueError, KeyError, TypeError):
        return None
    return digest if isinstance(digest, str) and digest.startswith("sha256:") else None


def failure(exc):
    return f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__


def clean(text):
    """A long-text line must not hold the pipe that starts performance data."""
    return str(text).replace("|", "¦")


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    user = os.environ.get("DOCKER_HUB_USER", "").strip()
    token = os.environ.get("DOCKER_HUB_TOKEN", "").strip()
    auth = registry_auth(user, token) if user and token else None

    try:
        status, body = get("/containers/json")
    except (OSError, http.client.HTTPException) as exc:
        print(f"DOCKER IMAGES UNKNOWN - could not reach the Docker API: {clean(failure(exc))}")
        return 3
    if status != 200:
        text = clean(answer_text(status, body))
        print(f"DOCKER IMAGES UNKNOWN - could not list the containers: {text}")
        return 3
    images = sorted({str(c.get("Image")) for c in json.loads(body) if c.get("Image")})

    lines = {name: [] for name in CLASSES}
    for image in images:
        path = quote(image, safe="/:@")
        try:
            status, body = get(f"/images/{path}/json")
            if status != 200:
                lines["unknown"].append((image, f"unknown  {image}: {answer_text(status, body)}"))
                continue
            digests = " ".join(json.loads(body).get("RepoDigests") or [])
            if not digests:
                lines["local"].append((image, f"local    {image}"))
                continue
            headers = {"X-Registry-Auth": auth} if auth and hub_image(image) else {}
            status, body = get(f"/distribution/{path}/json", headers)
        except (OSError, http.client.HTTPException, ValueError) as exc:
            lines["unknown"].append((image, f"unknown  {image}: {failure(exc)}"))
            continue
        digest = digest_of(body) if status == 200 else None
        if digest is None:
            kind = "limited" if "toomanyrequests" in body else "unknown"
            lines[kind].append((image, f"{kind:<8} {image}: {answer_text(status, body)}"))
        elif digest in digests:
            lines["current"].append((image, f"current  {image}"))
        else:
            lines["newer"].append((image, f"newer    {image} local: {digests} registry: {digest}"))

    counts = {name: len(lines[name]) for name in CLASSES}
    hub = f"logged in as {user}" if auth else "anonymous"
    code = 1 if counts["limited"] or counts["unknown"] else 0
    word = "WARNING" if code else "OK"
    perf = " ".join(
        f"'{name}'={counts[name]};{'0' if name in ('limited', 'unknown') else ''};;0;"
        for name in CLASSES
    )
    summary = ", ".join(f"{counts[name]} {name}" for name in CLASSES)
    print(f"DOCKER IMAGES {word} - {len(images)} images: {summary} | {perf}")

    print(f"  counts: {summary}")
    print(f"  docker hub: {hub}")
    current = ", ".join(image for image, _ in lines["current"])
    if current:
        print(f"  current: {clean(current)}")

    if not auth:
        print("INFO: Docker Hub was asked without a login")
        print("  Docker Hub allows few anonymous pulls per hour; a login raises the limit.")
    for image, line in lines["newer"]:
        print(f"INFO: Newer image: {clean(image)}")
        print(f"  {clean(line)}")
    for image, line in lines["limited"]:
        print(f"WARNING: Not checked, registry rate limit: {clean(image)}")
        print(f"  {clean(line)}")
        if not auth:
            print("  hint: a Docker Hub login in Settings raises the limit")
    for image, line in lines["unknown"]:
        print(f"WARNING: Not checked, registry error: {clean(image)}")
        print(f"  {clean(line)}")
        low = line.lower()
        if "403" in line or "forbidden" in low:
            print("  hint: the Docker proxy forbids this: its service lacks DISTRIBUTION: 1")
        elif auth and ("unauthorized" in low or "incorrect username or password" in low):
            print("  hint: the Docker Hub login in Settings is refused")
    for image, line in lines["local"]:
        print(f"INFO: Local image, cannot be checked: {clean(image)}")
        print(f"  {clean(line)}")
        print("  built or loaded on this host: it has no registry digest")
    return code


if __name__ == "__main__":
    sys.exit(main())
