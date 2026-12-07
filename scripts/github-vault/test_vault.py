"""Synthetic fixtures only. Temporary files stay inside scripts/github-vault/."""
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest

import vault

HERE = Path(__file__).resolve().parent
OWNER = 1
LEDGER = "11111111-1111-4111-8111-111111111111"
TIME = "2026-01-02T03:04:05Z"
BYTES = b"synthetic photo bytes (not a real image)"
HASH = hashlib.sha256(BYTES).hexdigest()
REF = {"path": f"attachments/{HASH}.jpg", "sha256": HASH}


def fixture():
    doc = vault.blank(OWNER, LEDGER)
    doc["tables"] = {
        "users": [{"id": 1, "name": "測試使用者", "email": "sample@example.invalid", "role": "user",
                   "preferredCurrency": "TWD", "warrantyReminderDays": 30, "createdAt": TIME,
                   "updatedAt": TIME, "lastSignedIn": TIME}],
        "categories": [
            {"id": 2, "userId": 1, "ownerKey": 1, "name": "測試類別", "isSystem": 0,
             "sortOrder": -1, "createdAt": TIME, "updatedAt": TIME},
            {"id": 9, "userId": None, "ownerKey": 0, "name": "系統類別", "isSystem": 1,
             "sortOrder": 0, "createdAt": TIME, "updatedAt": TIME}],
        "receiptDocuments": [{"id": 3, "userId": 1, "fileKey": copy.deepcopy(REF),
                              "contentType": "image/jpeg", "createdAt": TIME}],
        "receiptAnalysisHistory": [{"id": 4, "userId": 1, "receiptDocumentId": 3, "source": "capture",
                                    "merchantName": "測試商店", "purchaseAmount": "123.45", "currency": "TWD",
                                    "purchaseDate": "2026-01-02", "lineItems": [{"name": "合成名目", "quantity": 2,
                                    "purchaseAmount": 61.725, "fieldConfidence": {"name": "high", "purchaseAmount": "low"},
                                    "evidence": ["合成證據"]}], "fieldConfidence": {"merchantName": "high",
                                    "purchaseAmount": "medium", "currency": "high", "purchaseDate": "low"},
                                    "confidence": "medium", "evidence": ["合成證據"], "createdAt": TIME}],
        "items": [{"id": 5, "userId": 1, "categoryId": 2, "name": "合成名目", "merchantName": "測試商店",
                   "purchaseAmount": "123.45", "currency": "TWD", "purchaseDate": "2026-01-02",
                   "warrantyExpiryDate": "2027-01-02", "status": "sold", "note": "保留備註",
                   "customFields": {"材質": "合成"}, "imageKey": copy.deepcopy(REF), "imageUrl": None,
                   "receiptDocumentId": 3, "deletedAt": TIME, "createdAt": TIME, "updatedAt": TIME}],
        "exchangeRates": [{"id": 6, "baseCurrency": "USD", "quoteCurrency": "TWD", "rate": "32.12345678",
                           "rateDate": "2026-01-02", "provider": "historical-label", "fetchedAt": TIME}],
        "itemPhotos": [{"id": 7, "itemId": 5, "userId": 1, "imageKey": copy.deepcopy(REF),
                        "sortOrder": 2, "createdAt": TIME}],
    }
    return doc


class StructureTests(unittest.TestCase):
    def assert_invalid(self, doc, owner=OWNER, ledger=LEDGER):
        with self.assertRaises(vault.ValidationError):
            vault.validate(doc, owner, ledger)

    def test_empty(self):
        self.assertEqual(vault.validate(vault.blank(OWNER, LEDGER), OWNER, LEDGER), {})

    def test_all_schema_data_preserved_without_mutation(self):
        doc = fixture()
        before = copy.deepcopy(doc)
        self.assertEqual(vault.validate(doc, OWNER, LEDGER), {REF["path"]: HASH})
        self.assertEqual(doc, before)

    def test_blank_generates_fresh_uuid_and_no_rows(self):
        first, second = vault.blank(OWNER), vault.blank(OWNER)
        self.assertNotEqual(first["ledgerId"], second["ledgerId"])
        self.assertTrue(all(not rows for rows in first["tables"].values()))

    def test_owner_and_ledger_pinned(self):
        doc = fixture()
        self.assert_invalid(doc, owner=2)
        self.assert_invalid(doc, ledger="22222222-2222-4222-8222-222222222222")
        for owner in (True, 0, -1, 2**31, "1"):
            with self.subTest(owner=owner):
                self.assert_invalid(doc, owner=owner)

    def test_unsupported_version_and_uuid(self):
        for version in (True, 2, 1.0, "1"):
            with self.subTest(version=version):
                doc = fixture()
                doc["version"] = version
                self.assert_invalid(doc)
        for ledger in ("x", "00000000-0000-0000-0000-000000000000", LEDGER.replace("-", "")):
            with self.subTest(ledger=ledger):
                doc = fixture()
                doc["ledgerId"] = ledger
                self.assert_invalid(doc)

    def test_exact_columns(self):
        for table in vault.TABLES:
            for mode in ("missing", "extra"):
                with self.subTest(table=table, mode=mode):
                    doc = fixture()
                    row = doc["tables"][table][0]
                    if mode == "missing":
                        row.pop(next(iter(row)))
                    else:
                        row["unsupported"] = None
                    self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["unknown"] = []
        self.assert_invalid(doc)

    def test_nullable_fields_and_no_timezone_guess(self):
        doc = fixture()
        for table, columns in {
            "users": ("name", "email"),
            "receiptAnalysisHistory": ("receiptDocumentId", "merchantName", "purchaseAmount", "currency", "purchaseDate", "lineItems"),
            "items": ("merchantName", "warrantyExpiryDate", "note", "customFields", "imageKey", "receiptDocumentId", "deletedAt"),
        }.items():
            for field in columns:
                doc["tables"][table][0][field] = None
        doc["tables"]["users"][0]["createdAt"] = "2026-01-02T03:04:05.123456"
        vault.validate(doc, OWNER, LEDGER)

    def test_every_owned_table_rejects_other_owner(self):
        for table in ("users", "categories", "receiptDocuments", "receiptAnalysisHistory", "items", "itemPhotos"):
            with self.subTest(table=table):
                doc = fixture()
                if table == "users":
                    doc["tables"][table][0]["id"] = 2
                else:
                    doc["tables"][table][0]["userId"] = 2
                self.assert_invalid(doc)

    def test_system_and_personal_category_ownership(self):
        for index, key, value in ((0, "ownerKey", 2), (0, "userId", None), (1, "userId", 1), (1, "ownerKey", 1), (1, "isSystem", 0)):
            with self.subTest(index=index, key=key):
                doc = fixture()
                doc["tables"]["categories"][index][key] = value
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["items"][0]["categoryId"] = 9
        vault.validate(doc, OWNER, LEDGER)

    def test_all_foreign_keys(self):
        for table, field in (("items", "categoryId"), ("items", "receiptDocumentId"),
                             ("itemPhotos", "itemId"), ("receiptAnalysisHistory", "receiptDocumentId")):
            with self.subTest(table=table, field=field):
                doc = fixture()
                doc["tables"][table][0][field] = 999
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["users"] = []
        self.assert_invalid(doc)

    def test_unique_constraints(self):
        for table in vault.TABLES:
            with self.subTest(table=table):
                doc = fixture()
                doc["tables"][table].append(copy.deepcopy(doc["tables"][table][0]))
                self.assert_invalid(doc)
        for table in ("categories", "exchangeRates"):
            doc = fixture()
            row = copy.deepcopy(doc["tables"][table][0])
            row["id"] = 999
            doc["tables"][table].append(row)
            self.assert_invalid(doc)

    def test_money_losslessness(self):
        for value in (123.45, "123.4", "1e2", "01.00", "10000000000.00", "NaN", None):
            with self.subTest(value=value):
                doc = fixture()
                doc["tables"]["items"][0]["purchaseAmount"] = value
                self.assert_invalid(doc)
        for value in ("-123.45", "0.00", "9999999999.99"):
            doc = fixture()
            doc["tables"]["items"][0]["purchaseAmount"] = value
            vault.validate(doc, OWNER, LEDGER)
        doc = fixture()
        doc["tables"]["exchangeRates"][0]["rate"] = "1.00"
        self.assert_invalid(doc)

    def test_calendar_timestamp_enum_and_length(self):
        cases = (("purchaseDate", "2026-02-30"), ("purchaseDate", "2026-1-2"),
                 ("createdAt", "2026-01-02T03:04:05+99:99"), ("createdAt", "2026-01-02T03:04:05+01:60"),
                 ("createdAt", "not a date"),
                 ("status", "unknown"), ("name", "a" * 101), ("id", True))
        for field, value in cases:
            with self.subTest(field=field, value=value):
                doc = fixture()
                doc["tables"]["items"][0][field] = value
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["categories"][0]["isSystem"] = False
        self.assert_invalid(doc)

    def test_receipt_json_types(self):
        for field, value in (("quantity", True), ("quantity", float("inf")), ("purchaseAmount", "1.00"), ("evidence", [1])):
            with self.subTest(field=field):
                doc = fixture()
                doc["tables"]["receiptAnalysisHistory"][0]["lineItems"][0][field] = value
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["receiptAnalysisHistory"][0]["fieldConfidence"]["currency"] = "certain"
        self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["items"][0]["customFields"] = {"x": 1}
        self.assert_invalid(doc)

    def test_url_rejection_everywhere(self):
        for value in ("https://example.invalid/a", "HTTP://example.invalid", "//example.invalid/a", "data:image/png;base64,xx", "file:/tmp/file", "ftp://host", "git@host: https://host"):
            with self.subTest(value=value):
                doc = fixture()
                doc["tables"]["items"][0]["note"] = value
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["items"][0]["imageUrl"] = "legacy-provider-key"
        self.assert_invalid(doc)

    def test_recursive_secret_fields_and_patterns(self):
        for key in ("openId", "loginMethod", "password", "API_KEY", "access-token", "private_key", "Authorization", "seedPhrase", "githubPAT"):
            with self.subTest(key=key):
                doc = fixture()
                doc["tables"]["items"][0]["customFields"] = {key: "never print this"}
                self.assert_invalid(doc)
        for value in ("ghp_" + "a" * 36, "github_pat_" + "a" * 30,
                      "-----BEGIN PRIVATE KEY-----", "AKIA" + "A" * 16,
                      "password=synthetic", "Bearer " + "a" * 30):
            with self.subTest(pattern=value[:8]):
                doc = fixture()
                doc["tables"]["items"][0]["note"] = value
                self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["users"][0]["openId"] = "synthetic-auth-identity"
        self.assert_invalid(doc)

    def test_no_secret_echo_in_error(self):
        secret = "ghp_" + "s" * 36
        doc = fixture()
        doc["tables"]["items"][0]["customFields"] = {secret: "x"}
        with self.assertRaises(vault.ValidationError) as caught:
            vault.validate(doc, OWNER, LEDGER)
        self.assertNotIn(secret, str(caught.exception))

    def test_attachment_path_rejection(self):
        paths = ("/attachments/x.jpg", "../attachments/x.jpg", "attachments/../x.jpg", "attachments//x.jpg",
                 "attachments/./x.jpg", "attachments\\x.jpg", "attachments/%2e%2e/x.jpg", "attachments/.env",
                 "attachments/x.jpg?token=abc", "attachments/x.jpg#fragment", "https://host/x.jpg",
                 "C:/attachments/x.jpg", "attachments/x.json", "attachments/secrets/x.jpg", "attachments/x.sh")
        for path in paths:
            with self.subTest(path=path):
                doc = fixture()
                doc["tables"]["items"][0]["imageKey"]["path"] = path
                self.assert_invalid(doc)

    def test_hash_and_exact_attachment_object(self):
        for value in (HASH.upper(), "a" * 63, "g" * 64, None):
            doc = fixture()
            doc["tables"]["items"][0]["imageKey"]["sha256"] = value
            self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["items"][0]["imageKey"]["url"] = "not allowed"
        self.assert_invalid(doc)
        doc = fixture()
        doc["tables"]["items"][0]["imageKey"]["sha256"] = "0" * 64
        self.assert_invalid(doc)

    def test_nesting_limit(self):
        nested = {}
        for _ in range(70):
            nested = {"x": nested}
        with self.assertRaises(vault.ValidationError):
            vault.scan_safety(nested)


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="test-vault-", dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root, self.doc = vault.initialize(self.base / "vault", OWNER, LEDGER)

    def write_fixture(self):
        self.doc = fixture()
        (self.root / "ledger.json").write_text(json.dumps(self.doc, ensure_ascii=False), encoding="utf-8")
        (self.root / REF["path"]).write_bytes(BYTES)

    def test_init_empty_layout_permissions_and_load(self):
        self.assertEqual({entry.name for entry in self.root.iterdir()}, {"ledger.json", "attachments"})
        self.assertEqual(list((self.root / "attachments").iterdir()), [])
        self.assertEqual(self.root.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.root / "ledger.json").stat().st_mode & 0o777, 0o600)
        root, doc = vault.load_document(self.root)
        self.assertEqual(doc, self.doc)
        vault.validate(doc, OWNER, LEDGER)
        vault.check_attachments(root, {})

    def test_existing_directory_and_files_never_overwritten(self):
        original = (self.root / "ledger.json").read_bytes()
        with self.assertRaises(FileExistsError):
            vault.initialize(self.root, OWNER, LEDGER)
        self.assertEqual((self.root / "ledger.json").read_bytes(), original)
        empty = self.base / "existing-empty"
        empty.mkdir()
        with self.assertRaises(FileExistsError):
            vault.initialize(empty, OWNER, LEDGER)

    def test_cli_json_and_exit_codes(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = vault.main(["init", str(self.base / "cli"), "--owner-id", "1", "--ledger-id", LEDGER])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout.getvalue())["ledgerId"], LEDGER)
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = vault.main(["validate", str(self.root), "--owner-id", "1", "--ledger-id", LEDGER, "--check-attachments"])
        self.assertEqual(code, 0)
        self.assertFalse(json.loads(stdout.getvalue())["repositoryPrivacyVerified"])
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = vault.main(["validate", str(self.root), "--owner-id", "2", "--ledger-id", LEDGER])
        self.assertEqual(code, 2)
        self.assertFalse(json.loads(stderr.getvalue())["ok"])
        self.assertEqual(stdout.getvalue(), "")

    def test_only_explicit_hash_check_reads_attachment_bytes(self):
        self.write_fixture()
        root, doc = vault.load_document(self.root)
        references = vault.validate(doc, OWNER, LEDGER)
        vault.check_attachments(root, references)
        (self.root / REF["path"]).write_bytes(b"changed")
        # Structure-only validation intentionally still passes: scope is explicit.
        vault.validate(doc, OWNER, LEDGER)
        with self.assertRaises(vault.ValidationError):
            vault.check_attachments(root, references)

    def test_missing_and_unreferenced_attachments(self):
        self.write_fixture()
        references = vault.validate(self.doc, OWNER, LEDGER)
        (self.root / REF["path"]).unlink()
        with self.assertRaises(vault.ValidationError):
            vault.check_attachments(self.root, references)
        (self.root / REF["path"]).write_bytes(BYTES)
        (self.root / "attachments" / "untracked.env").write_text("synthetic forbidden file")
        with self.assertRaises(vault.ValidationError):
            vault.check_attachments(self.root, references)

    def test_symlink_root_ledger_parent_and_attachment(self):
        link = self.base / "link"
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(vault.ValidationError):
            vault.load_document(link)
        with self.assertRaises(vault.ValidationError):
            vault.initialize(link / "new", OWNER, LEDGER)
        original = self.base / "original.json"
        (self.root / "ledger.json").rename(original)
        (self.root / "ledger.json").symlink_to(original)
        with self.assertRaises(vault.ValidationError):
            vault.load_document(self.root)
        (self.root / "ledger.json").unlink()
        original.rename(self.root / "ledger.json")
        self.write_fixture()
        (self.root / REF["path"]).unlink()
        (self.root / REF["path"]).symlink_to(self.root / "ledger.json")
        with self.assertRaises(vault.ValidationError):
            vault.check_attachments(self.root, vault.validate(self.doc, OWNER, LEDGER))
        (self.root / REF["path"]).unlink()
        (self.root / "attachments" / "nested").symlink_to(self.base, target_is_directory=True)
        with self.assertRaises(vault.ValidationError):
            vault.check_attachments(self.root, {})

    def test_json_duplicate_keys_nonfinite_invalid_utf8_and_size(self):
        for raw in (b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":Infinity}', b'not json', b'\xff'):
            with self.subTest(raw=raw):
                (self.root / "ledger.json").write_bytes(raw)
                with self.assertRaises(vault.ValidationError):
                    vault.load_document(self.root)
        (self.root / "ledger.json").write_bytes(b" " * (vault.MAX_JSON_BYTES + 1))
        with self.assertRaises(vault.ValidationError):
            vault.load_document(self.root)


if __name__ == "__main__":
    unittest.main()
