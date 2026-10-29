# SPDX-License-Identifier: AGPL-3.0-or-later
"""contract/backends/users.py: accounts, sessions, roles and the per-user file space (docs/multiuser.md).

    python -m unittest tests/users_test.py -v
"""
import json, os, shutil, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
WEBOS = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(WEBOS, "contract", "backends"))
sys.path.insert(0, os.path.join(WEBOS, "tools", "contract"))
import users as U  # noqa: E402

PW, PW2, PW3 = "correct horse 1", "battery staple 2", "tr0ub4dor & 3"


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t

    def tick(self, s):
        self.t += s


class Base(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="nucleo-users-")
        self.clock = Clock()
        self.sys_dir = self.p("system")
        self.shared_dir = self.p("shared")
        self.media = self.p("media")
        for d in (self.sys_dir, self.shared_dir, self.media):
            os.makedirs(d)
        self.u = self.make()

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def p(self, *a):
        return os.path.join(self.root, *a)

    def make(self, **kw):
        args = dict(shared={"/system": U.Mount(self.sys_dir, write="admin"), "/shared": U.Mount(self.shared_dir),
                            "/media": U.Mount(self.media, write="admin")},
                    pin_verifier=lambda pin: pin == "123456", clock=self.clock, mono=self.clock, log2n=4,
                    exclusive=False)
        args.update(kw)
        return U.Users(self.p("auth"), self.p("home"), **args)

    def admin(self):
        tok, user = self.u.setup("Nicola", PW, physical=True, ip="10.0.0.2")
        return tok, user

    def req(self, method, path, body=None, token="", ip="10.0.0.9", **headers):
        h = {"host": "nucleo.local"}
        if token:
            h["cookie"] = "%s=%s" % (U.COOKIE, token)
        h.update(headers)
        raw = json.dumps(body).encode() if body is not None else b""
        return U.Request(method, path, body=raw, headers=h, ip=ip)


class Passwords(unittest.TestCase):
    def test_roundtrip_and_format(self):
        h = U.hash_password(PW, log2n=4)
        self.assertTrue(h.startswith("scrypt$4$8$1$"))
        self.assertEqual(U.verify_password(PW, h, log2n=4), (True, False))
        self.assertEqual(U.verify_password(PW + "x", h, log2n=4), (False, False))
        self.assertNotEqual(h, U.hash_password(PW, log2n=4), "a fresh salt every time")

    def test_cheaper_hash_is_redone(self):
        h = U.hash_password(PW, log2n=4)
        self.assertEqual(U.verify_password(PW, h, log2n=5), (True, True))

    def test_pbkdf2_still_verifies(self):
        import base64, hashlib
        salt = b"0123456789abcdef"
        d = hashlib.pbkdf2_hmac("sha256", PW.encode(), salt, 1000, 32)
        b = lambda x: base64.urlsafe_b64encode(x).decode().rstrip("=")
        ok, rehash = U.verify_password(PW, "pbkdf2_sha256$1000$%s$%s" % (b(salt), b(d)))
        self.assertTrue(ok)
        self.assertTrue(rehash, "moves to scrypt at the next sign-in")

    def test_garbage_never_matches_nor_raises(self):
        for s in ("", "x", "scrypt$99$8$1$aa$bb", "scrypt$4$8$1$!!$??", "pbkdf2_sha256$0$a$b", None):
            self.assertEqual(U.verify_password(PW, s), (False, False))


class Setup(Base):
    def test_off_until_setup(self):
        self.assertFalse(self.u.multi)
        self.assertIsNone(self.u.gate(self.req("GET", "/api/pty")), "no accounts: the old pairing decides")
        self.assertEqual(self.u.status_fields(self.req("GET", "/api/auth/status")), {"multi": False, "setup": True})

    def test_needs_a_proof(self):
        with self.assertRaises(U.AuthError) as e:
            self.u.setup("Nicola", PW, ip="10.0.0.5")
        self.assertEqual(e.exception.code, "proof_required")
        with self.assertRaises(U.AuthError):
            self.u.setup("Nicola", PW, pin="000000", ip="10.0.0.5")
        tok, user = self.u.setup("Nicola", PW, pin="123456", ip="10.0.0.5")
        self.assertEqual(user, {"id": "u1", "name": "Nicola", "role": "admin"})
        self.assertTrue(self.u.session(tok))

    def test_only_once(self):
        self.admin()
        with self.assertRaises(U.AuthError) as e:
            self.u.setup("Other", PW2, physical=True)
        self.assertEqual(e.exception.code, "already_set_up")

    def test_setup_token_once_and_expires(self):
        tok = self.u.issue_setup_token(ttl=60)
        with self.assertRaises(U.AuthError):
            self.u.setup("Nicola", PW, token="wrong")
        self.clock.tick(61)
        with self.assertRaises(U.AuthError):
            self.u.setup("Nicola", PW, token=tok)
        tok = self.u.issue_setup_token(ttl=60)
        self.u.setup("Nicola", PW, token=tok)
        self.assertFalse(os.path.exists(self.p("auth", "setup-token.json")), "burnt on use")

    def test_wrong_pins_lock_the_address(self):
        for _ in range(U.IP_FAILS):
            with self.assertRaises(U.AuthError):
                self.u.setup("N", PW, pin="000000", ip="10.0.0.66")
        with self.assertRaises(U.AuthError) as e:
            self.u.setup("N", PW, pin="123456", ip="10.0.0.66")
        self.assertEqual(e.exception.code, "locked")
        self.u.setup("N", PW, pin="123456", ip="10.0.0.2")   # someone else, from another address, still can

    def test_adopts_existing_data_by_moving_it(self):
        data, conf = self.p("old", "data"), self.p("old", "config")
        os.makedirs(os.path.join(data, "Documents"))
        os.makedirs(conf)
        with open(os.path.join(data, "Documents", "note.txt"), "w") as f:
            f.write("mine")
        u = self.make(adopt={"data": data, "config": conf})
        u.setup("Nicola", PW, physical=True)
        self.assertFalse(os.path.exists(data))
        with open(os.path.join(self.p("home", "u1", "data", "Documents", "note.txt"))) as f:
            self.assertEqual(f.read(), "mine")

    def test_weak_passwords(self):
        for pw in ("short", "password", "aaaaaaaaaa", "Nicola"):
            with self.assertRaises(U.AuthError) as e:
                self.u.setup("Nicola", pw, physical=True)
            self.assertIn(e.exception.code, ("weak_password",))


class Login(Base):
    def setUp(self):
        super().setUp()
        self.atok, _ = self.admin()
        self.anna = self.u.create("u1", "Anna", PW2)

    def test_login_by_name_any_case_or_id(self):
        for name in ("anna", "ANNA", "u2"):
            tok, user = self.u.login(name, PW2, ip="10.0.0.3")
            self.assertEqual(user["id"], "u2")

    def test_same_answer_for_unknown_name_and_wrong_password(self):
        codes = []
        for name, pw in (("nobody", PW2), ("Anna", PW3)):
            with self.assertRaises(U.AuthError) as e:
                self.u.login(name, pw, ip="10.0.0.%d" % len(codes))
            codes.append((e.exception.code, e.exception.status))
        self.assertEqual(codes[0], codes[1])

    def test_lockout_per_address_does_not_lock_the_owner_elsewhere(self):
        for _ in range(U.IP_FAILS):
            with self.assertRaises(U.AuthError):
                self.u.login("Anna", "nope nope", ip="10.6.6.6")
        with self.assertRaises(U.AuthError) as e:
            self.u.login("Anna", PW2, ip="10.6.6.6")
        self.assertEqual(e.exception.code, "locked")
        self.assertGreater(e.exception.extra["retry_after"], 0)
        self.u.login("Anna", PW2, ip="10.0.0.3")
        self.clock.tick(U.IP_WINDOW + 1)
        self.u.login("Anna", PW2, ip="10.6.6.6")

    def test_account_ceiling_stops_only_suspect_addresses(self):
        for i in range(U.ACCOUNT_FAILS):
            with self.assertRaises(U.AuthError):
                self.u.login("Anna", "nope nope", ip="10.9.%d.1" % i)
        with self.assertRaises(U.AuthError) as e:
            self.u.login("Anna", PW2, ip="10.9.0.1")
        self.assertEqual(e.exception.code, "locked")
        self.u.login("Anna", PW2, ip="192.168.1.20")

    def test_disabled(self):
        self.u.update("u1", "u2", disabled=True)
        with self.assertRaises(U.AuthError) as e:
            self.u.login("Anna", PW2)
        self.assertEqual(e.exception.code, "disabled")

    def test_active_limit(self):
        u = self.make(max_active=2)
        u.login("Anna", PW2)
        with self.assertRaises(U.AuthError) as e:
            u.create("u1", "Bob", PW3) and u.login("Bob", PW3)
        self.assertEqual(e.exception.code, "active_limit")
        u.login("Anna", PW2)         # someone already signed in may open another browser

    def test_session_expiry(self):
        tok, _ = self.u.login("Anna", PW2)
        self.clock.tick(U.IDLE - 10)
        self.assertTrue(self.u.session(tok), "used: the idle clock restarts")
        self.clock.tick(U.IDLE + 1)
        self.assertIsNone(self.u.session(tok))
        tok, _ = self.u.login("Anna", PW2, remember=True)
        for _ in range(40):
            self.clock.tick(86400)
            if not self.u.session(tok):
                break
        self.assertIsNone(self.u.session(tok), "no session outlives the absolute limit")

    def test_sessions_survive_a_restart(self):
        tok, _ = self.u.login("Anna", PW2)
        self.assertTrue(self.make().session(tok))

    def test_only_a_hash_of_the_token_is_stored(self):
        tok, _ = self.u.login("Anna", PW2)
        with open(self.p("auth", "sessions.json")) as f:
            self.assertNotIn(tok, f.read())

    def test_password_change_revokes_other_sessions(self):
        t1, _ = self.u.login("Anna", PW2)
        t2, _ = self.u.login("Anna", PW2)
        t3 = self.u.change_password(t1, PW2, PW3)
        self.assertIsNone(self.u.session(t1))
        self.assertIsNone(self.u.session(t2))
        self.assertTrue(self.u.session(t3))
        self.u.login("Anna", PW3)

    def test_admin_reset_forces_a_change(self):
        tok, _ = self.u.login("Anna", PW2)
        self.u.update("u1", "u2", password=PW3)
        self.assertIsNone(self.u.session(tok), "a reset signs the user out everywhere")
        tok, user = self.u.login("Anna", PW3)
        self.assertTrue(user["must_change"])
        with self.assertRaises(U.AuthError) as e:
            self.u.gate(self.req("GET", "/api/fs/list", token=tok))
        self.assertEqual(e.exception.code, "must_change")
        tok = self.u.change_password(tok, PW3, "a new one 4")
        self.assertTrue(self.u.gate(self.req("GET", "/api/fs/list", token=tok)))


class Administration(Base):
    def setUp(self):
        super().setUp()
        self.admin()

    def test_max_users(self):
        for n in range(2, 6):
            self.u.create("u1", "User%d" % n, PW2)
        with self.assertRaises(U.AuthError) as e:
            self.u.create("u1", "Six", PW2)
        self.assertEqual(e.exception.code, "users_max")

    def test_names_unique_and_never_an_id(self):
        self.u.create("u1", "Anna", PW2)
        for bad in ("anna", "ANNA", "u7", "a/b", "", "x" * 33):
            with self.assertRaises(U.AuthError, msg=bad):
                self.u.create("u1", bad, PW2)

    def test_last_admin_is_kept(self):
        for change in ({"role": "user"}, {"disabled": True}):
            with self.assertRaises(U.AuthError) as e:
                self.u.update("u1", "u1", **change)
            self.assertEqual(e.exception.code, "last_admin")
        with self.assertRaises(U.AuthError):
            self.u.delete("u1", "u1")
        self.u.create("u1", "Second", PW2, role="admin")
        self.u.update("u1", "u1", role="user")

    def test_ids_are_never_reused(self):
        self.u.create("u1", "Anna", PW2)
        self.u.delete("u1", "u2")
        self.assertEqual(self.u.create("u1", "Bob", PW2)["id"], "u3")

    def test_delete_archives_by_default(self):
        self.u.create("u1", "Anna", PW2)
        with open(self.p("home", "u2", "data", "a.txt"), "w") as f:
            f.write("x")
        self.u.delete("u1", "u2")
        self.assertFalse(os.path.exists(self.p("home", "u2")))
        attic = os.listdir(self.p("home", ".deleted"))
        self.assertEqual(len(attic), 1)
        self.assertTrue(attic[0].startswith("u2-"))

    def test_erase_needs_the_admins_password(self):
        self.u.create("u1", "Anna", PW2)
        with self.assertRaises(U.AuthError) as e:
            self.u.delete("u1", "u2", data="erase", confirm_password="wrong pass")
        self.assertEqual(e.exception.code, "bad_credentials")
        self.assertTrue(os.path.exists(self.p("home", "u2")))
        self.u.delete("u1", "u2", data="erase", confirm_password=PW)
        self.assertFalse(os.path.exists(self.p("home", "u2")))
        self.assertFalse(os.path.exists(self.p("home", ".deleted")))

    def test_disable_and_role_change_sign_out(self):
        self.u.create("u1", "Anna", PW2)
        tok, _ = self.u.login("Anna", PW2)
        self.u.update("u1", "u2", role="admin")
        self.assertIsNone(self.u.session(tok))

    def test_sessions_visibility_and_revoke(self):
        self.u.create("u1", "Anna", PW2)
        self.u.create("u1", "Bob", PW3)
        ta, _ = self.u.login("Anna", PW2)
        tb, _ = self.u.login("Bob", PW3)
        ga = self.u.gate(self.req("GET", "/api/users/sessions", token=ta))
        mine = self.u.sessions_of(ga)
        self.assertEqual({s["user"] for s in mine}, {"u2"})
        self.assertTrue(all("key" not in s for s in mine), "never the stored hash")
        bob = [s for s in self.u.sessions_of(self.u.gate(self.req("GET", "/api/users/sessions", token=self.u.login("Nicola", PW)[0])))
               if s["user"] == "u3"][0]
        with self.assertRaises(U.AuthError):
            self.u.revoke(ga, bob["id"])            # Anna cannot close Bob's session
        self.assertTrue(self.u.session(tb))

    def test_audit(self):
        self.u.create("u1", "Anna", PW2)
        with self.assertRaises(U.AuthError):
            self.u.login("Anna", "nope nope", ip="10.1.1.1")
        evs = [(e["ev"], e["ok"]) for e in self.u.audit_tail()]
        self.assertEqual(evs, [("setup", True), ("create", True), ("login", False)])
        with open(self.p("auth", "audit.log")) as f:
            self.assertNotIn("nope nope", f.read(), "never a password")

    def test_quota(self):
        self.u.create("u1", "Anna", PW2, quota=1000)
        anna = {"id": "u2", "role": "user"}
        self.u.quota_check(anna, 600)
        with self.assertRaises(U.AuthError) as e:
            self.u.quota_check(anna, 600)
        self.assertEqual((e.exception.code, e.exception.status), ("no_space", 507))
        self.u.quota_check({"id": "u1", "role": "admin"}, 10 ** 12)   # no quota: never refused


class Files(Base):
    def setUp(self):
        super().setUp()
        self.admin()
        self.u.create("u1", "Anna", PW2)
        self.u.create("u1", "Bob", PW3)
        self.nic = {"id": "u1", "role": "admin"}
        self.anna = {"id": "u2", "role": "user"}
        self.bob = {"id": "u3", "role": "user"}

    def test_same_logical_path_different_folders(self):
        a = self.u.resolve(self.anna, "/data/Documents/n.txt", write=True)
        b = self.u.resolve(self.bob, "/data/Documents/n.txt", write=True)
        self.assertNotEqual(a, b)
        self.assertTrue(a.startswith(self.p("home", "u2", "data")))
        self.assertTrue(self.u.resolve(self.anna, "/system/config/settings.json").startswith(self.p("home", "u2", "config")))
        self.assertTrue(self.u.resolve(self.anna, "/system/registry/apps.json").startswith(self.sys_dir))

    def test_no_way_out(self):
        for bad in ("/data/../home/u3", "data/x", "/data/a\\..\\b", "/data/\x00", "/data/./../x"):
            with self.assertRaises(U.AuthError, msg=bad):
                self.u.resolve(self.anna, bad)
        with self.assertRaises(U.AuthError) as e:
            self.u.resolve(self.anna, "/home/u3/data/x")
        self.assertEqual(e.exception.code, "not_found")

    def test_roles_on_shared_mounts(self):
        self.u.resolve(self.anna, "/media/song.mp3")
        self.u.resolve(self.anna, "/shared/x.txt", write=True)
        for path in ("/media/song.mp3", "/system/registry/apps.json"):
            with self.assertRaises(U.AuthError):
                self.u.resolve(self.anna, path, write=True)
            self.u.resolve(self.nic, path, write=True)

    def test_mount_roots_cannot_be_written(self):
        for who in (self.anna, self.nic):
            for root in ("/data", "/shared", "/system/config"):
                with self.assertRaises(U.AuthError, msg=root):
                    self.u.resolve(who, root, write=True)
                self.u.resolve(who, root, write=True, mkdir=True)   # mkdirp walks through it: "it exists"
            self.u.resolve(who, "/data")     # listing it is fine
        self.u.resolve(self.nic, "/system", write=True, mkdir=True)
        self.u.resolve(self.anna, "/system", write=True, mkdir=True)   # it exists: made, on the way to /system/config
        with self.assertRaises(U.AuthError):
            self.u.resolve(self.anna, "/system/registry", write=True, mkdir=True)   # a NEW folder: the mount's own rules
        with self.assertRaises(U.AuthError):
            self.u.resolve(self.anna, "/system", write=True)                       # and writing there stays the admin's

    def test_admin_cannot_reach_another_users_files(self):
        self.assertTrue(self.u.resolve(self.nic, "/data/x").startswith(self.p("home", "u1")))
        self.assertNotIn("/home/u2", self.u.mounts_for(self.nic))
        with self.assertRaises(ValueError):
            self.make(shared={"/all": U.Mount(self.p("home"))})
        with self.assertRaises(ValueError):
            self.make(shared={"/all": U.Mount(self.root)})
        with self.assertRaises(ValueError):
            self.make(shared={"/data/x": U.Mount(self.shared_dir)})

    def test_symlink_into_another_user_is_refused(self):
        link = self.p("home", "u2", "data", "peek")
        try:
            os.symlink(self.p("home", "u3", "data"), link, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks not allowed here")
        with self.assertRaises(U.AuthError):
            self.u.resolve(self.anna, "/data/peek/secret.txt")

    def test_symlink_into_a_shared_mount_keeps_its_rules(self):
        link = self.p("home", "u2", "data", "Music")
        try:
            os.symlink(self.media, link, target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks not allowed here")
        self.u.resolve(self.anna, "/data/Music/a.mp3")
        with self.assertRaises(U.AuthError):
            self.u.resolve(self.anna, "/data/Music/a.mp3", write=True)

    def test_device_state_per_user(self):
        a = self.u.state_path(self.anna, "lang")
        b = self.u.state_path(self.bob, "lang")
        self.assertNotEqual(a, b)
        self.assertEqual(a, self.u.resolve(self.anna, "/system/config/lang"), "the same file the user sees as /system/config")
        for bad in ("../x", "a/b", "", ".hidden", "x" * 65):
            with self.assertRaises(ValueError, msg=bad):
                self.u.state_path(self.anna, bad)
        with self.assertRaises(U.AuthError):
            self.u.state_path({"id": "u99", "role": "user"}, "lang")

    def test_mounts_listing(self):
        self.assertEqual(self.u.mounts_for(self.anna), ["/data", "/media", "/shared", "/system", "/system/config"])


class Roles(Base):
    def test_precedence(self):
        r = U.Roles({"/api/x/*": "user", "POST /api/x/*": "admin", "/api/x/y": "public", "GET /api/x/y": "admin"})
        self.assertEqual(r.role("GET", "/api/x/y"), "admin")       # method + exact path
        self.assertEqual(r.role("POST", "/api/x/y"), "public")     # exact path
        self.assertEqual(r.role("POST", "/api/x/z"), "admin")      # prefix, method-specific first
        self.assertEqual(r.role("GET", "/api/x/z"), "user")
        self.assertEqual(r.role("GET", "/api/nothing"), "admin")   # deny by default

    def test_the_contract_table(self):
        import check_roles
        problems, rows = check_roles.check()
        self.assertEqual(problems, [])
        public = sorted({(m, p) for m, p, role, _ in rows if role == "public"})
        # Widening this list is a security decision: change it here on purpose, never by accident.
        self.assertEqual(public, [("GET", "/api/auth/status"), ("GET", "/api/lang"), ("GET", "/api/status"),
                                  ("GET", "/api/system/caps"), ("POST", "/api/auth/login"), ("POST", "/api/auth/setup"),
                                  ("POST", "/api/pair"), ("POST", "/api/pair/speak")])

    def test_gate(self):
        tok, _ = self.admin()
        self.u.create("u1", "Anna", PW2)
        ta, _ = self.u.login("Anna", PW2)
        for path, who, ok in (("/api/fs/list", "", "signin_required"), ("/api/fs/list", ta, True),
                              ("/api/pty", ta, "forbidden"), ("/api/pty", tok, True),
                              ("/api/system/caps", "", True), ("/api/users", ta, "forbidden")):
            try:
                g = self.u.gate(self.req("GET", path, token=who))
                got = True if g else g
            except U.AuthError as e:
                got = e.code
            self.assertEqual(got, ok, path)

    def test_csrf_origin(self):
        tok, _ = self.admin()
        with self.assertRaises(U.AuthError) as e:
            self.u.gate(self.req("POST", "/api/fs/write", token=tok, origin="https://evil.example"))
        self.assertEqual(e.exception.code, "bad_origin")
        self.u.gate(self.req("POST", "/api/fs/write", token=tok, origin="http://nucleo.local"))
        self.u.gate(self.req("POST", "/api/fs/write", token=tok))        # no Origin: not a browser's cross-site POST
        self.u.gate(self.req("GET", "/api/fs/list", token=tok, origin="https://evil.example"))


class Routes(Base):
    def call(self, method, path, body=None, token="", **kw):
        r = self.u.handle(self.req(method, path, body, token=token, **kw))
        self.assertIsNotNone(r, path)
        return r

    def token_of(self, r):
        c = [v for k, v in r.headers() if k == "Set-Cookie"][0]
        return c.split(";")[0].split("=", 1)[1]

    def test_flow(self):
        self.assertIsNone(self.u.handle(self.req("GET", "/api/fs/list")), "not ours")
        r = self.call("POST", "/api/auth/login", {"user": "x", "password": PW})
        self.assertEqual(r.body["error"], "not_set_up")
        r = self.call("POST", "/api/auth/setup", {"name": "Nicola", "password": PW, "pin": "123456"})
        self.assertEqual(r.status, 200)
        cookie = [v for k, v in r.headers() if k == "Set-Cookie"][0]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        admin = self.token_of(r)
        r = self.call("POST", "/api/users/create", {"name": "Anna", "password": PW2}, token=admin)
        self.assertEqual(r.body["user"]["id"], "u2")
        r = self.call("POST", "/api/auth/login", {"user": "anna", "password": PW2, "remember": True})
        self.assertIn("Max-Age", [v for k, v in r.headers() if k == "Set-Cookie"][0])
        anna = self.token_of(r)
        self.assertEqual(self.call("GET", "/api/users", token=anna).status, 403)
        users = self.call("GET", "/api/users", token=admin).body
        self.assertEqual([u["name"] for u in users["users"]], ["Nicola", "Anna"])
        self.assertTrue(all("hash" not in u for u in users["users"]))
        st = self.u.status_fields(self.req("GET", "/api/auth/status", token=anna))
        self.assertEqual(st["user"], {"id": "u2", "name": "Anna", "role": "user"})
        self.assertTrue(st["paired"])
        r = self.call("POST", "/api/auth/logout", token=anna)
        self.assertIn("Max-Age=0", [v for k, v in r.headers() if k == "Set-Cookie"][0])
        self.assertFalse(self.u.status_fields(self.req("GET", "/api/auth/status", token=anna))["paired"])
        self.assertEqual(self.call("GET", "/api/users/audit", token=admin).status, 200)

    def test_https_cookie(self):
        r = self.u.handle(U.Request("POST", "/api/auth/setup", body=json.dumps({"name": "N", "password": PW}).encode(),
                                    headers={"host": "os.example.org"}, https=True, physical=True))
        c = [v for k, v in r.headers() if k == "Set-Cookie"][0]
        self.assertTrue(c.startswith(U.COOKIE_SECURE + "="))
        self.assertIn("Secure", c)

    def test_bad_bodies(self):
        self.admin()
        for body in (b"{", b"[1]", b"x" * (U.BODY_MAX + 1)):
            r = self.u.handle(U.Request("POST", "/api/auth/login", body=body, headers={"host": "h"}))
            self.assertEqual(r.body["error"], "bad_request")

    def test_users_list_on_the_sign_in_screen(self):
        self.admin()
        self.assertEqual(self.u.status_fields(self.req("GET", "/api/auth/status"))["users"], [{"id": "u1", "name": "Nicola"}])
        cloud = self.make(list_users=False)
        self.assertNotIn("users", cloud.status_fields(self.req("GET", "/api/auth/status")))


class Compatibility(Base):
    """What every edition already relies on keeps working once accounts are on."""

    def setUp(self):
        super().setUp()
        self.atok, _ = self.admin()
        self.u.create("u1", "Anna", PW2)

    def gate(self, path, method="GET", **kw):
        try:
            return self.u.gate(U.Request(method, path, headers={"host": "nucleo.local", **kw.pop("headers", {})}, **kw))
        except U.AuthError as e:
            return e.code

    def test_the_device_itself_needs_no_cookie(self):
        g = self.gate("/api/anima/chat", "POST", ip="127.0.0.1", local=True)
        self.assertTrue(g.device)
        self.assertEqual(g.user["id"], "u1", "the device's services act as its owner")
        self.assertTrue(self.u.resolve(g.user, "/data/x").startswith(self.p("home", "u1")))
        self.assertEqual(self.gate("/api/anima/chat", "POST", ip="192.168.42.10", physical=True), "signin_required",
                         "a browser on the USB cable signs in like any other")
        cloud = self.make(local_trust=False)
        self.assertEqual(self._code(cloud, U.Request("GET", "/api/fs/list", headers={"host": "h"}, local=True)),
                         "signin_required", "behind a proxy on the same machine loopback proves nothing")

    @staticmethod
    def _code(users, req):
        try:
            users.gate(req)
            return "allowed"
        except U.AuthError as e:
            return e.code

    def test_loopback_with_a_foreign_origin_is_not_the_device(self):
        evil = {"origin": "https://evil.example"}
        self.assertEqual(self.gate("/api/users/update", "POST", ip="127.0.0.1", local=True, headers=evil), "bad_origin")
        # a browser running ON the console, opened on the console's own address, signs in like any other
        own = {"origin": "http://nucleo.local"}
        self.assertEqual(self.gate("/api/users/update", "POST", ip="127.0.0.1", local=True, headers=own), "signin_required")

    def test_guessing_the_current_password_is_throttled(self):
        tok, _ = self.u.login("Anna", PW2, ip="10.0.0.3")
        for _ in range(U.IP_FAILS):
            with self.assertRaises(U.AuthError):
                self.u.change_password(tok, "wrong guess 1", PW3, ip="10.0.0.3")
        with self.assertRaises(U.AuthError) as e:
            self.u.change_password(tok, PW2, PW3, ip="10.0.0.3")
        self.assertEqual(e.exception.code, "locked")
        for _ in range(U.IP_FAILS):
            with self.assertRaises(U.AuthError):
                self.u.delete("u1", "u2", data="erase", confirm_password="wrong guess 2", ip="10.0.0.4")
        with self.assertRaises(U.AuthError) as e:
            self.u.delete("u1", "u2", data="erase", confirm_password=PW, ip="10.0.0.4")
        self.assertEqual(e.exception.code, "locked")

    def test_signed_route_passes_without_a_session(self):
        g = self.gate("/api/cast/file")
        self.assertEqual((g.user, g.role), (None, "signed"))
        self.assertEqual(self.gate("/api/cast/play", "POST"), "signin_required")

    def test_reads_the_shell_makes_for_everyone(self):
        anna, _ = self.u.login("Anna", PW2)
        cookie = {"cookie": "%s=%s" % (U.COOKIE, anna)}
        for path in ("/api/diag", "/api/cpu", "/api/heap", "/api/pty/caps", "/api/anima/net", "/api/update/log"):
            self.assertIsInstance(self.gate(path, headers=cookie), U.Grant, path)
        for path, method in (("/api/pty", "GET"), ("/api/anima/net", "POST"), ("/api/time/set", "POST")):
            self.assertEqual(self.gate(path, method, headers=cookie), "forbidden", path)

    def test_old_pairing_routes_say_accounts_are_on(self):
        for path in ("/api/pair", "/api/pair/mode", "/api/pair/speak", "/api/unpair"):
            r = self.u.handle(U.Request("POST", path, body=b'{"pin":"123456"}', headers={"host": "h"}))
            self.assertEqual((r.status, r.body["error"]), (409, "accounts_on"), path)
        fresh = U.Users(self.p("a2"), self.p("h2"), exclusive=False, log2n=4)
        self.assertIsNone(fresh.handle(U.Request("POST", "/api/pair", headers={"host": "h"})), "no accounts: the backend's own")

    def test_old_shells_see_a_lock(self):
        st = self.u.status_fields(U.Request("GET", "/api/auth/status", headers={"host": "h"}))
        self.assertEqual((st["required"], st["auth"], st["paired"]), (True, "account", False))

    def test_not_canonical_paths_are_refused(self):
        anna, _ = self.u.login("Anna", PW2)
        cookie = {"cookie": "%s=%s" % (U.COOKIE, anna)}
        for path in ("/api/fs/../users/create", "/api/fs/%2e%2e/users/create", "//api/users", "/api/fs/./list",
                     "/api/fs/%2F%2Fx", "/api/fs\\..\\users"):
            self.assertEqual(self.gate(path, "POST", headers=cookie), "bad_request", path)
            r = self.u.handle(U.Request("POST", path, headers={"host": "h", **cookie}))
            self.assertTrue(r is None or r.status == 400, path)

    def test_base_path(self):
        cloud = self.make(base="/nucleo/")
        anna, _ = cloud.login("Anna", PW2)
        req = U.Request("GET", "/nucleo/api/users", headers={"host": "h", "cookie": "%s=%s" % (U.COOKIE, anna)})
        self.assertEqual(self._code(cloud, req), "forbidden")
        self.assertEqual(cloud.handle(req).status, 403)
        self.assertIsNotNone(cloud.handle(U.Request("POST", "/nucleo/api/auth/login",
                                                    body=json.dumps({"user": "anna", "password": PW2}).encode(),
                                                    headers={"host": "h"})))

    def test_behind_a_proxy(self):
        h = {"host": "127.0.0.1:8790", "x-forwarded-for": "203.0.113.7, 10.0.0.1", "x-forwarded-proto": "https",
             "x-forwarded-host": "os.example.org", "origin": "https://os.example.org"}
        r = U.Request.behind_proxy("POST", "/api/fs/write", headers=h, remote="127.0.0.1",
                                   trusted=("127.0.0.1", "10.0.0.1"))
        self.assertEqual((r.ip, r.https, r.local, r.physical), ("203.0.113.7", True, False, False))
        self.assertTrue(self.u._same_origin(r.headers["origin"], r.headers["host"]), "CSRF check sees the public host")
        spoof = U.Request.behind_proxy("GET", "/", headers=h, remote="198.51.100.9")
        self.assertEqual((spoof.ip, spoof.https, spoof.headers["host"]), ("198.51.100.9", False, "127.0.0.1:8790"),
                         "forwarded headers from anyone but the proxy are ignored")

    def test_names_and_passwords_typed_on_any_keyboard(self):
        composed, decomposed = "José", "José"
        self.u.create("u1", composed, "café crème 9")
        tok, user = self.u.login(decomposed, "café crème 9")
        self.assertEqual(user["name"], composed)
        with self.assertRaises(U.AuthError) as e:
            self.u.create("u1", decomposed, PW3)
        self.assertEqual(e.exception.code, "name_taken")

    def test_clock_going_back(self):
        tok, _ = self.u.login("Anna", PW2)
        self.clock.tick(-10 * 365 * 86400)          # rebooted without a clock battery
        self.assertTrue(self.u.session(tok))
        self.clock.tick(10 * 365 * 86400 + 60)      # found the network again
        self.assertTrue(self.u.session(tok))

    def test_throttling_ignores_the_wall_clock(self):
        mono = Clock()
        u = self.make(mono=mono)
        for _ in range(U.IP_FAILS):
            with self.assertRaises(U.AuthError):
                u.login("Anna", "nope nope", ip="10.6.6.6")
        self.clock.tick(10 * 365 * 86400)           # the date jumps: the lockout does not end with it
        with self.assertRaises(U.AuthError) as e:
            u.login("Anna", PW2, ip="10.6.6.6")
        self.assertEqual(e.exception.code, "locked")
        mono.tick(U.IP_WINDOW + 1)
        u.login("Anna", PW2, ip="10.6.6.6")

    def test_one_process_per_folder(self):
        try:
            import fcntl  # noqa: F401
        except ImportError:
            self.skipTest("no flock on this system")
        a = self.make(exclusive=True)
        with self.assertRaises(RuntimeError):
            self.make(exclusive=True)
        a.close()
        self.make(exclusive=True).close()

    def test_damaged_accounts_file_never_means_no_accounts(self):
        self.u.create("u1", "Bob", PW3)            # a second save: the previous version is kept
        self.assertTrue(os.path.exists(self.p("auth", "users.json.bak")))
        with open(self.p("auth", "users.json"), "w") as f:
            f.write("{ half a file")
        with self.assertRaises(RuntimeError):
            self.make()

    def test_rescue_from_the_shell(self):
        self.u.update("u1", "u2", disabled=True)
        tok, _ = self.u.login("Nicola", PW)
        self.u.close()
        import io
        old = sys.stdin
        sys.stdin = io.StringIO("a brand new one 5\n")
        try:
            import contextlib
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(U.main(["--auth", self.p("auth"), "--home", self.p("home"), "reset-password", "nicola"]), 0)
            self.assertIn("Nicola", out.getvalue())
        finally:
            sys.stdin = old
        u = self.make()
        self.assertIsNone(u.session(tok), "the old sessions are closed")
        u.login("Nicola", "a brand new one 5")

    def test_device_can_manage_accounts(self):
        r = self.u.handle(U.Request("POST", "/api/users/update", body=json.dumps({"id": "u1", "password": "rescued pass 6"}).encode(),
                                    headers={"host": "h"}, ip="127.0.0.1", local=True))
        self.assertEqual(r.status, 200, r.body)
        self.assertEqual(self.u.audit_tail()[-1]["actor"], "device")


if __name__ == "__main__":
    unittest.main()
