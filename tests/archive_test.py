# SPDX-License-Identifier: AGPL-3.0-or-later
"""contract/backends/archive.py: the cloud archive's backend side, one archive per user (docs/cloud-archive.md)."""
import datetime, json, os, shutil, sys, tempfile, unittest, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "contract", "backends"))
import archive as A  # noqa: E402

CREDS = {"account": "0" * 32, "bucket": "nucleo-test", "access_key_id": "TESTKEYID0001",
         "secret_access_key": "test-secret-not-real-0001", "cap_bytes": 1000}


class FakeBucket(A.Archive):
    """The bucket in memory: s3() is the only door to the network, replaced here."""

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.objects = {}

    def s3(self, method, key="", query=None, body=b""):
        if method == "GET" and query:
            pre = query["prefix"]
            items = "".join("<Contents><Key>%s</Key><Size>%d</Size></Contents>" % (k, len(v))
                            for k, v in sorted(self.objects.items()) if k.startswith(pre))
            return 200, ('<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">%s'
                         '<IsTruncated>false</IsTruncated></ListBucketResult>' % items).encode()
        if method == "GET":
            return (200, self.objects[key]) if key in self.objects else (404, b"")
        if method == "PUT":
            self.objects[key] = body
            return 200, b""
        if method == "DELETE":
            self.objects.pop(key, None)
            return 204, b""
        return 400, b""


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nucleo-arc-")
        self.creds = os.path.join(self.dir, "archive.json")
        A.write_credentials(self.creds, CREDS)
        self.arc = FakeBucket(self.creds)
        self.owner, self.anna, self.bob = {"id": "u1"}, {"id": "u2"}, {"id": "u3"}

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def call(self, method, rest, user, body=b""):
        return self.arc.handle(method, rest, lambda n: body if len(body) <= n else None, user)


class Relay(Base):
    def test_each_user_has_a_prefix_decided_by_the_session(self):
        ct = os.urandom(40)
        self.assertEqual(self.call("POST", "object/indice", self.anna, ct)[0], 200)
        self.assertIn("u/u2/indice", self.arc.objects)
        self.assertEqual(self.call("GET", "object/indice", self.bob)[0], 404, "Bob never reaches Anna's objects")
        self.assertEqual(self.call("GET", "object/indice", self.anna)[1], ct)
        for bad in ("../u2/indice", "u/u2/indice", "b/xyz", "indice/../chiave"):
            self.assertEqual(self.call("GET", "object/" + bad, self.bob)[0], 400, bad)

    def test_an_archive_from_before_accounts_stays_the_owners(self):
        self.arc.objects["n/chiave"] = os.urandom(60)
        self.assertEqual(self.call("GET", "object/chiave", self.owner)[0], 200)
        self.assertEqual(self.call("GET", "object/chiave", None)[0], 200, "a device without accounts")
        self.assertEqual(self.call("GET", "object/chiave", self.anna)[0], 404)

    def test_only_ciphertext_and_a_cap_per_user(self):
        self.assertEqual(self.call("POST", "object/indice", self.anna, b"plain")[0], 400)
        self.assertEqual(self.call("POST", "object/b/" + "a" * 32, self.anna, os.urandom(900))[0], 200)
        self.assertEqual(self.call("POST", "object/b/" + "b" * 32, self.anna, os.urandom(200))[0], 507)
        self.assertEqual(self.call("POST", "object/b/" + "b" * 32, self.bob, os.urandom(200))[0], 200, "Bob has his own cap")
        status, st = self.call("GET", "status", self.anna)
        self.assertEqual((st["mode"], st["used"], st["objects"]), ("relay", 900, 1))

    def test_delete_only_names_of_the_shape_and_only_ones_own(self):
        self.arc.objects["u/u3/b/" + "c" * 32] = os.urandom(40)
        out = self.call("POST", "delete", self.anna, json.dumps({"names": ["b/" + "c" * 32]}).encode())
        self.assertEqual(out[0], 200)
        self.assertIn("u/u3/b/" + "c" * 32, self.arc.objects, "Anna's delete never touches Bob's prefix")
        self.assertEqual(self.call("POST", "delete", self.anna, json.dumps({"names": ["../x"]}).encode())[0], 400)

    def test_not_configured(self):
        os.remove(self.creds)
        self.assertEqual(self.call("GET", "status", self.anna)[0], 409)

    def test_credentials_file_is_private(self):
        if os.name == "nt":
            self.skipTest("file modes")
        self.assertEqual(os.stat(self.creds).st_mode & 0o777, 0o600)


class Sign(Base):
    def setUp(self):
        super().setUp()
        self.arc = FakeBucket(self.creds, mode="sign")

    def test_signs_one_object_of_ones_own_prefix_for_five_minutes(self):
        status, out = self.call("POST", "sign", self.anna, json.dumps({"method": "PUT", "name": "indice"}).encode())
        self.assertEqual(status, 200)
        u = urllib.parse.urlparse(out["url"])
        self.assertEqual(u.scheme, "https")
        self.assertEqual(u.path, "/nucleo-test/u/u2/indice")
        q = urllib.parse.parse_qs(u.query)
        self.assertEqual(q["X-Amz-Expires"], ["300"])
        self.assertNotIn(CREDS["secret_access_key"], out["url"], "the secret never leaves the device")
        for bad in ({"method": "POST", "name": "indice"}, {"method": "GET", "name": "../u3/indice"}, {"method": "GET"}):
            self.assertEqual(self.call("POST", "sign", self.anna, json.dumps(bad).encode())[0], 400, bad)
        self.assertEqual(self.call("GET", "object/indice", self.anna)[0], 404, "no relay routes in sign mode")

    def test_aws_documentation_vector(self):
        # AWS S3 docs, "Authenticating Requests: Using Query Parameters", the presigned GET example.
        url = A.presign("AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "examplebucket.s3.amazonaws.com",
                        "/test.txt", "GET", "us-east-1", 86400, datetime.datetime(2013, 5, 24, tzinfo=datetime.timezone.utc))
        self.assertTrue(url.endswith("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"), url)


if __name__ == "__main__":
    unittest.main()
