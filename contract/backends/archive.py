# SPDX-License-Identifier: AGPL-3.0-or-later
"""The encrypted cloud archive, backend side (capability cloud.archive, docs/cloud-archive.md). Stdlib only, 3.7+.

The browser encrypts everything (shell/nucleo-archive.js); this module only ever handles opaque objects with random
names. It keeps the bucket credentials (a 0600 file, never sent back) and either
  * relays the objects to an S3-compatible bucket, signing its requests with AWS SigV4 (mode "relay": cloud server,
    Handheld), or
  * signs, for ONE object at a time, a URL valid at most 5 minutes that the browser fetches itself (mode "sign": a
    device too small to carry 8 MiB pieces).
Each user has a prefix of their own, decided here from the signed-in user, never from the request.

    arc = Archive("/var/lib/nucleo/archive.json", mode="relay", owner="u1")
    status, payload = arc.handle(method, rest, read_body, user)    # rest: what follows /api/archive/
    # user: the account (users.py Grant.user) or None on a device without accounts

Credentials file (JSON): {"account": "<32 hex>", "bucket": "<name>", "access_key_id": "...",
"secret_access_key": "..."}; optional "endpoint" (default <account>.r2.cloudflarestorage.com), "region" ("auto"),
"cap_bytes" (per user, default 9 GB, below R2's free tier). Give the key that one bucket only.
"""
import datetime
import hashlib
import hmac
import http.client
import json
import os
import re
import ssl
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET

LEGACY_PREFIX = "n/"                             # an archive created before accounts: its owner keeps it here
PIECE_MAX = 8 * 1024 * 1024 + 64 * 1024          # 8 MiB of ciphertext + IV and tag
CAP_DEFAULT = 9 * 1000 ** 3
DELETE_MAX = 200
SIGN_TTL = 300
NAME_RE = re.compile(r"^(b/[0-9a-f]{32}|indice|chiave|recupero)$")
HOST_RE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")
UID_RE = re.compile(r"^u[0-9]{1,6}$")
NS = "{http://s3.amazonaws.com/doc/2006-03-01/}"


def _q(s):
    return urllib.parse.quote(str(s), safe="-_.~")


def validate(c):
    """The credentials if well formed, else None."""
    if not isinstance(c, dict):
        return None
    if not all(isinstance(c.get(k), str) and c.get(k) for k in ("bucket", "access_key_id", "secret_access_key")):
        return None
    if not re.match(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", c["bucket"]):
        return None
    if not re.match(r"^[\x21-\x7e]{8,256}$", c["access_key_id"]) or not re.match(r"^[\x21-\x7e]{16,256}$", c["secret_access_key"]):
        return None
    host = c.get("endpoint") or ("%s.r2.cloudflarestorage.com" % c.get("account", "")
                                 if re.match(r"^[0-9a-f]{32}$", c.get("account", "")) else "")
    if not HOST_RE.match(host or ""):
        return None
    region = c.get("region", "auto")
    if not re.match(r"^[a-z0-9-]{2,32}$", region):
        return None
    cap = c.get("cap_bytes", CAP_DEFAULT)
    if isinstance(cap, bool) or not isinstance(cap, int) or cap < 1:
        return None
    return dict(c, endpoint=host, region=region, cap_bytes=cap)


def write_credentials(path, c):
    if not validate(c):
        raise ValueError("credentials: bucket, access_key_id, secret_access_key and account (or endpoint) are required")
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(c, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _signing_key(secret, day, region):
    k = ("AWS4" + secret).encode()
    for part in (day, region, "s3", "aws4_request"):
        k = hmac.new(k, part.encode(), hashlib.sha256).digest()
    return k


def presign(access_key, secret, host, path, method="GET", region="us-east-1", expires=SIGN_TTL, when=None):
    """An AWS SigV4 query-signed URL (https://host/path?X-Amz-...) for one request, with only `host` signed."""
    now = when or datetime.datetime.now(datetime.timezone.utc)
    amz, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
    scope = "%s/%s/s3/aws4_request" % (day, region)
    query = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": "%s/%s" % (access_key, scope),
             "X-Amz-Date": amz, "X-Amz-Expires": str(int(expires)), "X-Amz-SignedHeaders": "host"}
    q = "&".join("%s=%s" % (_q(k), _q(v)) for k, v in sorted(query.items()))
    canonical = "\n".join([method, urllib.parse.quote(path, safe="/-_.~"), q, "host:%s\n" % host, "host", "UNSIGNED-PAYLOAD"])
    to_sign = "\n".join(["AWS4-HMAC-SHA256", amz, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    sig = hmac.new(_signing_key(secret, day, region), to_sign.encode(), hashlib.sha256).hexdigest()
    return "https://%s%s?%s&X-Amz-Signature=%s" % (host, urllib.parse.quote(path, safe="/-_.~"), q, sig)


class Archive:
    def __init__(self, credentials_file, mode="relay", owner="u1"):
        if mode not in ("relay", "sign"):
            raise ValueError("mode")
        self.file, self.mode, self.owner = credentials_file, mode, owner
        self.lock = threading.Lock()
        self.ledgers = {}                       # prefix -> ({name: bytes}, counted at)
        self.connect = lambda host: http.client.HTTPSConnection(host, 443, timeout=120, context=ssl.create_default_context())

    def conf(self):
        try:
            with open(self.file, encoding="utf-8") as f:
                return validate(json.load(f))
        except (OSError, ValueError):
            return None

    def prefix(self, user):
        """The user's own part of the bucket. Never derived from the request."""
        if user is None or user.get("id") == self.owner:
            return LEGACY_PREFIX
        uid = user.get("id", "")
        if not UID_RE.match(uid):
            raise ValueError("user id")
        return "u/%s/" % uid

    # ── the bucket, signed with SigV4 ──
    def s3(self, method, key="", query=None, body=b""):
        c = self.conf()
        path = "/" + c["bucket"] + ("/" + urllib.parse.quote(key, safe="/") if key else "")
        q = "&".join("%s=%s" % (_q(k), _q(v)) for k, v in sorted((query or {}).items()))
        now = datetime.datetime.now(datetime.timezone.utc)
        amz, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
        digest = hashlib.sha256(body).hexdigest()
        headers = {"host": c["endpoint"], "x-amz-content-sha256": digest, "x-amz-date": amz}
        signed = ";".join(sorted(headers))
        canonical = "\n".join([method, path, q, "".join("%s:%s\n" % (k, headers[k]) for k in sorted(headers)), signed, digest])
        scope = "%s/%s/s3/aws4_request" % (day, c["region"])
        to_sign = "\n".join(["AWS4-HMAC-SHA256", amz, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        headers["Authorization"] = "AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s" % (
            c["access_key_id"], scope, signed,
            hmac.new(_signing_key(c["secret_access_key"], day, c["region"]), to_sign.encode(), hashlib.sha256).hexdigest())
        conn = self.connect(c["endpoint"])
        conn.request(method, path + ("?" + q if q else ""), body=body or None, headers=headers)
        r = conn.getresponse()
        return r.status, r.read()

    def ledger(self, prefix, fresh=False):
        got = self.ledgers.get(prefix)
        if fresh or got is None or time.time() - got[1] > 600:
            out, token = {}, None
            for _ in range(100):
                q = {"list-type": "2", "prefix": prefix, "max-keys": "1000"}
                if token:
                    q["continuation-token"] = token
                status, body = self.s3("GET", query=q)
                if status != 200:
                    raise OSError("bucket listing: %d" % status)
                root = ET.fromstring(body)
                for o in root.findall(NS + "Contents"):
                    key = o.findtext(NS + "Key")[len(prefix):]
                    if prefix == LEGACY_PREFIX or NAME_RE.match(key):
                        out[key] = int(o.findtext(NS + "Size") or 0)
                if root.findtext(NS + "IsTruncated") != "true":
                    break
                token = root.findtext(NS + "NextContinuationToken")
            got = (out, time.time())
            self.ledgers[prefix] = got
        return got[0]

    # ── routes: (status, payload), payload a dict (JSON) or bytes ──
    def handle(self, method, rest, read_body, user=None):
        c = self.conf()
        if not c:
            return 409, {"ok": False, "error": "not_configured", "configured": False}
        try:
            pre = self.prefix(user)
        except ValueError:
            return 403, {"ok": False, "error": "forbidden"}
        try:
            if method == "GET" and rest == "status":
                if self.mode == "sign":
                    return 200, {"configured": True, "mode": "sign", "cap": c["cap_bytes"], "piece_max": PIECE_MAX,
                                 "used": None, "objects": None}
                with self.lock:
                    led = self.ledger(pre)
                return 200, {"configured": True, "mode": "relay", "used": sum(led.values()), "cap": c["cap_bytes"],
                             "objects": len(led), "piece_max": PIECE_MAX}
            if method == "POST" and rest == "sign":
                if self.mode != "sign":
                    return 404, {"ok": False, "error": "not_found"}
                try:
                    b = json.loads(read_body(4096) or b"{}")
                except ValueError:
                    b = None
                if not isinstance(b, dict) or b.get("method") not in ("GET", "PUT", "DELETE") \
                        or not isinstance(b.get("name"), str) or not NAME_RE.match(b["name"]):
                    return 400, {"ok": False, "error": "bad_request"}
                url = presign(c["access_key_id"], c["secret_access_key"], c["endpoint"],
                              "/%s/%s%s" % (c["bucket"], pre, b["name"]), b["method"], c["region"], SIGN_TTL)
                return 200, {"url": url, "method": b["method"], "headers": {}, "expires": int(time.time()) + SIGN_TTL}
            if self.mode != "relay":
                return 404, {"ok": False, "error": "not_found"}
            if rest.startswith("object/"):
                name = rest[len("object/"):]
                if not NAME_RE.match(name):
                    return 400, {"ok": False, "error": "bad_request"}
                if method == "GET":
                    status, body = self.s3("GET", pre + name)
                    if status == 404:
                        return 404, {"ok": False, "error": "not_found"}
                    if status != 200:
                        return 502, {"ok": False, "error": "storage"}
                    return 200, body
                if method == "POST":
                    body = read_body(PIECE_MAX)
                    if body is None:
                        return 413, {"ok": False, "error": "too_large"}
                    if len(body) < 28:            # IV 12 + tag 16: ciphertext is never shorter
                        return 400, {"ok": False, "error": "not_encrypted"}
                    with self.lock:
                        led = self.ledger(pre)
                        if sum(led.values()) - led.get(name, 0) + len(body) > c["cap_bytes"]:
                            return 507, {"ok": False, "error": "no_space"}
                        status, _ = self.s3("PUT", pre + name, body=body)
                        if status != 200:
                            return 502, {"ok": False, "error": "storage"}
                        led[name] = len(body)
                    return 200, {"ok": True, "bytes": len(body)}
            if method == "POST" and rest == "delete":
                try:
                    names = json.loads(read_body(64 * 1024) or b"{}").get("names")
                except (ValueError, AttributeError):
                    names = None
                if not isinstance(names, list) or not names or len(names) > DELETE_MAX \
                        or not all(isinstance(n, str) and NAME_RE.match(n) for n in names):
                    return 400, {"ok": False, "error": "bad_request"}
                removed = 0
                with self.lock:
                    led = self.ledger(pre)
                    for n in names:
                        status, _ = self.s3("DELETE", pre + n)
                        if status in (200, 204):
                            led.pop(n, None)
                            removed += 1
                return 200, {"ok": True, "removed": removed}
        except (OSError, http.client.HTTPException, ET.ParseError) as e:
            self.ledgers.pop(pre, None)           # count again from the bucket next time
            return 502, {"ok": False, "error": "offline", "detail": type(e).__name__}
        return 404, {"ok": False, "error": "not_found"}
