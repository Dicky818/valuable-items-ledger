#!/usr/bin/env python3
"""Offline, standard-library-only JSON ledger vault v1. No provider APIs."""

import argparse
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import uuid

FORMAT = "valuable-items-ledger-vault"
VERSION = 1
MAX_JSON_BYTES = 16 * 1024 * 1024
TABLES = (
    "users", "categories", "receiptDocuments", "receiptAnalysisHistory",
    "items", "exchangeRates", "itemPhotos",
)
CONFIDENCE = ("high", "medium", "low")
# Deliberately conservative. This is not a complete DLP/secret detector.
SECRET_KEYS = {
    "openid", "loginmethod", "password", "passwd", "pwd", "secret", "secrets",
    "token", "tokens", "accesstoken", "refreshtoken", "idtoken", "apikey",
    "privatekey", "clientsecret", "credentials", "credential", "authorization",
    "cookie", "cookies", "session", "sessionid", "databaseurl", "connectionstring",
    "githubtoken", "githubpat", "oauth", "jwt", "signingkey", "awssecretaccesskey",
    "awsaccesskeyid", "encryptionkey", "recoveryphrase", "seedphrase", "mnemonic",
}
URL_PATTERN = re.compile(
    r"(?:[a-z][a-z0-9+.-]*://|(?:https?|ftp|file|data|javascript|mailto|ssh|git):|//)",
    re.IGNORECASE,
)
SECRET_PATTERN = re.compile(
    r"(?:\bgh[pousr]_[A-Za-z0-9_]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}"
    r"|-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    r"|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"
    r"|\b(?:sk_live_|sk_test_|sk-proj-)[A-Za-z0-9_-]{12,}"
    r"|\b(?:Bearer\s+[A-Za-z0-9._~+/-]{12,})"
    r"|\b(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret)\s*[:=])",
    re.IGNORECASE,
)
EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif", ".tif", ".tiff", ".bmp", ".pdf"}


class ValidationError(ValueError):
    """An expected validation error; messages never include submitted values."""


def fail(where, message):
    raise ValidationError(f"{where}: {message}")


def exact_object(value, fields, where):
    if not isinstance(value, dict):
        fail(where, "expected an object")
    if set(value) != set(fields):
        fail(where, "missing or unsupported fields")


def array(value, where):
    if not isinstance(value, list):
        fail(where, "expected an array")


def integer(value, where, positive=False):
    if type(value) is not int or not -(2**31) <= value <= 2**31 - 1:
        fail(where, "expected a signed 32-bit integer")
    if positive and value <= 0:
        fail(where, "expected a positive integer")


def string(value, where, maximum=None):
    if not isinstance(value, str):
        fail(where, "expected a string")
    if maximum is not None and len(value) > maximum:
        fail(where, "string exceeds schema length")


def choice(value, values, where):
    if value not in values or type(value) not in (str, int):
        fail(where, "unsupported enum value")
    if isinstance(value, bool):
        fail(where, "booleans are not integer flags")


def day(value, where):
    string(value, where)
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        fail(where, "expected YYYY-MM-DD")
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        fail(where, "invalid calendar date")


def timestamp(value, where):
    string(value, where)
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])?", value):
        fail(where, "expected ISO timestamp; offset optional, never inferred")
    try:
        dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        fail(where, "invalid timestamp")


def decimal_string(value, where, precision=12, scale=2):
    string(value, where)
    # Never round or convert a JSON float for SQL DECIMAL values.
    if not re.fullmatch(rf"-?(?:0|[1-9][0-9]{{0,{precision - scale - 1}}})\.[0-9]{{{scale}}}", value):
        fail(where, f"expected canonical DECIMAL({precision},{scale}) string")


def number(value, where):
    if type(value) not in (int, float) or (type(value) is float and not math.isfinite(value)):
        fail(where, "expected a finite JSON number")


def nullable(check):
    def wrapped(value, where):
        if value is not None:
            check(value, where)
    return wrapped


def text_limit(maximum):
    return lambda value, where: string(value, where, maximum)


def enum(*values):
    return lambda value, where: choice(value, values, where)


def string_array(value, where):
    array(value, where)
    for index, entry in enumerate(value):
        string(entry, f"{where}[{index}]")


def custom_fields(value, where):
    if not isinstance(value, dict):
        fail(where, "expected string-to-string object")
    for index, (key, entry) in enumerate(value.items()):
        string(key, f"{where}.key[{index}]")
        string(entry, f"{where}.value[{index}]")


def field_confidence(value, where):
    fields = ("merchantName", "purchaseAmount", "currency", "purchaseDate")
    exact_object(value, fields, where)
    for field in fields:
        choice(value[field], CONFIDENCE, f"{where}.{field}")


def line_items(value, where):
    array(value, where)
    for index, line in enumerate(value):
        at = f"{where}[{index}]"
        exact_object(line, ("name", "quantity", "purchaseAmount", "fieldConfidence", "evidence"), at)
        string(line["name"], at + ".name")
        number(line["quantity"], at + ".quantity")
        nullable(number)(line["purchaseAmount"], at + ".purchaseAmount")
        exact_object(line["fieldConfidence"], ("name", "purchaseAmount"), at + ".fieldConfidence")
        for field in ("name", "purchaseAmount"):
            choice(line["fieldConfidence"][field], CONFIDENCE, at + ".fieldConfidence." + field)
        string_array(line["evidence"], at + ".evidence")


def attachment(value, where):
    exact_object(value, ("path", "sha256"), where)
    path = value["path"]
    string(path, where + ".path")
    # POSIX relative paths only, no encodings, backslashes, hidden files or traversal.
    parts = path.split("/")
    if len(parts) < 2 or parts[0] != "attachments":
        fail(where, "path must be relative under attachments/")
    for part in parts[1:]:
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}", part) or part in (".", ".."):
            fail(where, "unsafe attachment path segment")
        if part.lower() in {"credentials", "secrets", "node_modules"}:
            fail(where, "forbidden attachment path segment")
    if Path(parts[-1]).suffix.lower() not in EXTENSIONS:
        fail(where, "unsupported photo/receipt file extension")
    if not isinstance(value["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", value["sha256"]):
        fail(where, "expected lowercase 64-character SHA-256")


def null_only(value, where):
    if value is not None:
        fail(where, "legacy public/provider URL must be null; use imageKey attachment")


ID = lambda value, where: integer(value, where, positive=True)
SCHEMA = {
    "users": {
        "id": ID, "name": nullable(string), "email": nullable(text_limit(320)),
        "role": enum("user", "admin"), "preferredCurrency": text_limit(3),
        "warrantyReminderDays": integer, "createdAt": timestamp,
        "updatedAt": timestamp, "lastSignedIn": timestamp,
    },
    "categories": {
        "id": ID, "userId": nullable(ID), "ownerKey": integer, "name": text_limit(50),
        "isSystem": enum(0, 1), "sortOrder": integer, "createdAt": timestamp, "updatedAt": timestamp,
    },
    "receiptDocuments": {
        "id": ID, "userId": ID, "fileKey": attachment, "contentType": text_limit(64), "createdAt": timestamp,
    },
    "receiptAnalysisHistory": {
        "id": ID, "userId": ID, "receiptDocumentId": nullable(ID),
        "source": enum("capture", "saved_proof"), "merchantName": nullable(text_limit(120)),
        "purchaseAmount": nullable(decimal_string), "currency": nullable(text_limit(3)),
        "purchaseDate": nullable(day), "lineItems": nullable(line_items),
        "fieldConfidence": field_confidence, "confidence": enum(*CONFIDENCE),
        "evidence": string_array, "createdAt": timestamp,
    },
    "items": {
        "id": ID, "userId": ID, "categoryId": ID, "name": text_limit(100),
        "merchantName": nullable(text_limit(120)), "purchaseAmount": decimal_string,
        "currency": text_limit(3), "purchaseDate": day, "warrantyExpiryDate": nullable(day),
        "status": enum("owned", "sold", "gifted", "lost"), "note": nullable(string),
        "customFields": nullable(custom_fields), "imageKey": nullable(attachment),
        "imageUrl": null_only, "receiptDocumentId": nullable(ID), "deletedAt": nullable(timestamp),
        "createdAt": timestamp, "updatedAt": timestamp,
    },
    "exchangeRates": {
        "id": ID, "baseCurrency": text_limit(3), "quoteCurrency": text_limit(3),
        "rate": lambda value, where: decimal_string(value, where, 18, 8),
        "rateDate": day, "provider": text_limit(64), "fetchedAt": timestamp,
    },
    "itemPhotos": {
        "id": ID, "itemId": ID, "userId": ID, "imageKey": attachment,
        "sortOrder": integer, "createdAt": timestamp,
    },
}


def scan_safety(value, where="$", depth=0):
    if depth > 64:
        fail(where, "JSON nesting exceeds safety limit")
    if isinstance(value, dict):
        for index, (key, entry) in enumerate(value.items()):
            if not isinstance(key, str):
                fail(where, "JSON object keys must be strings")
            normalized = re.sub(r"[^a-z0-9]", "", key.lower())
            if normalized in SECRET_KEYS:
                fail(where, "authentication/secret field is forbidden")
            scan_safety(key, f"{where}.key[{index}]", depth + 1)
            # Do not print arbitrary input keys/values, which may themselves be secrets.
            scan_safety(entry, f"{where}.value[{index}]", depth + 1)
    elif isinstance(value, list):
        for index, entry in enumerate(value):
            scan_safety(entry, f"{where}[{index}]", depth + 1)
    elif isinstance(value, str):
        if URL_PATTERN.search(value):
            fail(where, "external/public URL or URI is forbidden")
        if SECRET_PATTERN.search(value):
            fail(where, "possible credential/secret is forbidden")
    elif type(value) is float and not math.isfinite(value):
        fail(where, "non-finite JSON number is forbidden")


def valid_uuid(value, where):
    if not isinstance(value, str):
        fail(where, "expected canonical UUID")
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        fail(where, "expected canonical UUID")
    if str(parsed) != value or parsed.int == 0:
        fail(where, "expected nonzero lowercase canonical UUID")


def validate(document, expected_owner_id, expected_ledger_id):
    """Validate supplied data only. Does not load app data or attachment files."""
    ID(expected_owner_id, "expected ownerId")
    valid_uuid(expected_ledger_id, "expected ledgerId")
    scan_safety(document)
    exact_object(document, ("format", "version", "ledgerId", "ownerId", "tables"), "$")
    if document["format"] != FORMAT or type(document["version"]) is not int or document["version"] != VERSION:
        fail("$", "unsupported format/version")
    valid_uuid(document["ledgerId"], "$.ledgerId")
    ID(document["ownerId"], "$.ownerId")
    if document["ownerId"] != expected_owner_id or document["ledgerId"] != expected_ledger_id:
        fail("$", "ledger/owner identity mismatch")
    tables = document["tables"]
    exact_object(tables, TABLES, "$.tables")
    indexes = {}
    attachments = {}
    for table in TABLES:
        rows = tables[table]
        array(rows, f"$.tables.{table}")
        indexes[table] = {}
        for index, row in enumerate(rows):
            where = f"$.tables.{table}[{index}]"
            exact_object(row, SCHEMA[table], where)
            for field, check in SCHEMA[table].items():
                check(row[field], where + "." + field)
            if row["id"] in indexes[table]:
                fail(where, "duplicate row id")
            indexes[table][row["id"]] = row
            for field in ("imageKey", "fileKey"):
                ref = row.get(field)
                if ref is not None:
                    prior = attachments.setdefault(ref["path"], ref["sha256"])
                    if prior != ref["sha256"]:
                        fail(where, "same attachment path has conflicting hashes")

    users = indexes["users"]
    if len(users) > 1 or any(user_id != expected_owner_id for user_id in users):
        fail("$.tables.users", "only the expected owner's business profile may be stored")

    def foreign_key(row, field, table, where):
        if row[field] is not None and row[field] not in indexes[table]:
            fail(where, f"dangling {field} relation")

    unique_categories = set()
    for index, row in enumerate(tables["categories"]):
        where = f"$.tables.categories[{index}]"
        if row["isSystem"] == 1:
            if row["userId"] is not None or row["ownerKey"] != 0:
                fail(where, "system category must have userId null and ownerKey 0")
        else:
            if row["userId"] != expected_owner_id or row["ownerKey"] != expected_owner_id:
                fail(where, "personal category belongs to another owner")
            foreign_key(row, "userId", "users", where)
        key = (row["ownerKey"], row["name"])
        if key in unique_categories:
            fail(where, "duplicate category owner/name")
        unique_categories.add(key)

    for table in ("receiptDocuments", "receiptAnalysisHistory", "items", "itemPhotos"):
        for index, row in enumerate(tables[table]):
            where = f"$.tables.{table}[{index}]"
            if row["userId"] != expected_owner_id:
                fail(where, "row belongs to another owner")
            foreign_key(row, "userId", "users", where)
            if table in ("items", "receiptAnalysisHistory"):
                foreign_key(row, "receiptDocumentId", "receiptDocuments", where)
            if table == "items":
                foreign_key(row, "categoryId", "categories", where)
            if table == "itemPhotos":
                foreign_key(row, "itemId", "items", where)

    rate_keys = set()
    for index, row in enumerate(tables["exchangeRates"]):
        key = (row["baseCurrency"], row["quoteCurrency"], row["rateDate"])
        if key in rate_keys:
            fail(f"$.tables.exchangeRates[{index}]", "duplicate exchange-rate pair/date")
        rate_keys.add(key)
    return attachments


def blank(owner_id, ledger_id=None):
    ID(owner_id, "ownerId")
    ledger_id = str(uuid.uuid4()) if ledger_id is None else ledger_id
    valid_uuid(ledger_id, "ledgerId")
    return {"format": FORMAT, "version": VERSION, "ledgerId": ledger_id,
            "ownerId": owner_id, "tables": {table: [] for table in TABLES}}


def reject_symlink_components(path):
    path = Path(os.path.abspath(path))
    for part in (path, *path.parents):
        if part.is_symlink():
            fail("filesystem", "symlink paths are forbidden")
    return path


def initialize(directory, owner_id, ledger_id=None):
    document = blank(owner_id, ledger_id)
    root = reject_symlink_components(directory)
    # Exclusive mkdir: never merge into an existing directory or overwrite data.
    root.mkdir(parents=False, exist_ok=False)
    try:
        root.chmod(0o700)
        (root / "attachments").mkdir(mode=0o700)
        with (root / "ledger.json").open("x", encoding="utf-8") as handle:
            os.chmod(root / "ledger.json", 0o600)
            json.dump(document, handle, ensure_ascii=False, indent=2, allow_nan=False)
            handle.write("\n")
    except OSError:
        # Never remove user files on an error. A partial, newly created folder may remain.
        raise
    return root, document


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            fail("JSON", "duplicate object key")
        result[key] = value
    return result


def reject_constant(_value):
    fail("JSON", "non-finite JSON constant")


def load_document(directory):
    root = reject_symlink_components(directory)
    path = reject_symlink_components(root / "ledger.json")
    if not path.is_file():
        fail("filesystem", "ledger.json must be a regular file")
    with path.open("rb") as handle:
        raw = handle.read(MAX_JSON_BYTES + 1)
    if len(raw) > MAX_JSON_BYTES:
        fail("JSON", "ledger.json exceeds 16 MiB limit")
    try:
        return root, json.loads(raw.decode("utf-8"), object_pairs_hook=no_duplicate_keys, parse_constant=reject_constant)
    except (UnicodeError, json.JSONDecodeError, RecursionError, ValueError) as exc:
        if isinstance(exc, ValidationError):
            raise
        fail("JSON", "invalid UTF-8/JSON or excessive nesting")


def check_attachments(directory, references):
    """Explicit local file/hash check, not file-content classification or DLP."""
    root = reject_symlink_components(directory)
    attachment_root = reject_symlink_components(root / "attachments")
    if not attachment_root.is_dir():
        fail("attachments", "attachments/ directory is missing")
    found = set()
    for current, dirs, files in os.walk(attachment_root, followlinks=False):
        for name in dirs + files:
            path = Path(current) / name
            if path.is_symlink():
                fail("attachments", "symlinks are forbidden")
            if name in files:
                if not path.is_file():
                    fail("attachments", "only regular files are allowed")
                relative = path.relative_to(root).as_posix()
                if relative not in references:
                    fail("attachments", "unreferenced file is forbidden")
                found.add(relative)
    if found != set(references):
        fail("attachments", "referenced file is missing")
    for relative, expected_hash in references.items():
        path = reject_symlink_components(root / relative)
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != expected_hash:
            fail("attachments", "SHA-256 mismatch")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="create a new empty vault directory; never overwrite")
    init.add_argument("directory", type=Path)
    init.add_argument("--owner-id", required=True, type=int, help="explicit local owner id; no identity lookup")
    init.add_argument("--ledger-id", help="canonical UUID; otherwise a fresh UUID is generated")
    check = commands.add_parser("validate", help="read only supplied ledger.json; no application data access")
    check.add_argument("directory", type=Path)
    check.add_argument("--owner-id", required=True, type=int)
    check.add_argument("--ledger-id", required=True, help="expected UUID from a separately trusted source")
    check.add_argument("--check-attachments", action="store_true", help="explicitly read local attachment files and verify hashes")
    args = parser.parse_args(argv)
    try:
        if args.command == "init":
            root, document = initialize(args.directory, args.owner_id, args.ledger_id)
            result = {"ok": True, "command": "init", "ledgerPath": str(root / "ledger.json"),
                      "ledgerId": document["ledgerId"], "ownerId": document["ownerId"],
                      "scope": "empty-local-vault-only", "repositoryPrivacyVerified": False}
        else:
            root, document = load_document(args.directory)
            references = validate(document, args.owner_id, args.ledger_id)
            if args.check_attachments:
                check_attachments(root, references)
            result = {"ok": True, "command": "validate", "ledgerId": document["ledgerId"],
                      "ownerId": document["ownerId"], "rows": {table: len(document["tables"][table]) for table in TABLES},
                      "attachments": len(references),
                      "scope": "structure-relations-identity-and-local-hashes" if args.check_attachments else "structure-relations-identity-only",
                      "repositoryPrivacyVerified": False, "completeSecretDetection": False}
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return 0
    except (ValidationError, OSError, RecursionError) as exc:
        message = str(exc) if isinstance(exc, ValidationError) else "local filesystem operation failed; no existing data overwritten"
        print(json.dumps({"ok": False, "error": message}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
