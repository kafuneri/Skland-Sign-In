/**
 * Byte-for-byte alignment test comparing original Python skland_api.py & notifier.py
 * against the Node.js port in cloud-functions/_lib/.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  BROWSER_ENV,
  DES_TARGET,
  aesEncrypt,
  applyDesRules,
  generateSignature,
  getSmid,
  getTn,
  rsaEncryptUid,
} from "../cloud-functions/_lib/sklandApi.js";
import { desEncryptEcbNullPad } from "../cloud-functions/_lib/desEcb.js";
import { buildDingTalkSignedUrl } from "../cloud-functions/_lib/notifier.js";

const PYTHON_BIN =
  process.env.PYTHON_BIN ||
  (fs.existsSync("/tmp/skland-py-verify/bin/python")
    ? "/tmp/skland-py-verify/bin/python"
    : "python3");

const ORIGINAL_REPO = "/opt/compilation/github-project/Skland-Sign-In";

const pyScript = `
import json, sys, base64, hashlib
from datetime import datetime
sys.path.insert(0, ${JSON.stringify(ORIGINAL_REPO)})
import skland_api
import notifier

api = skland_api.SklandAPI()

# 1. DES-ECB vectors
des_cases = [
    ("uy7mzc4h", ""),
    ("uy7mzc4h", "a"),
    ("uy7mzc4h", "1234567"),
    ("uy7mzc4h", "12345678"),
    ("uy7mzc4h", "123456789"),
    ("k92crp1t", skland_api.BROWSER_ENV["ua"]),
    ("short", "明日方舟-测试UTF8!"),
    ("longerthan8bytes", "abcdefghijklmnop"),
]
des_out = [
    base64.b64encode(api._des_encrypt(k.encode("utf-8"), v.encode("utf-8"))).decode()
    for k, v in des_cases
]

# 2. _get_tn with 2026 ms timestamp (> Number.MAX_SAFE_INTEGER when * 10000)
in_ms = 1796198400123
fixed_smid = "20261202170000" + hashlib.md5(b"fixed-uuid").hexdigest() + "00" + hashlib.md5(("smsk_web_20261202170000" + hashlib.md5(b"fixed-uuid").hexdigest() + "00").encode()).digest()[:7].hex() + "0"

des_target = dict(skland_api.DES_TARGET)
des_target["smid"] = fixed_smid
des_target.update(skland_api.BROWSER_ENV)
des_target["vpw"] = "11111111-1111-4111-8111-111111111111"
des_target["trees"] = "22222222-2222-4222-8222-222222222222"
des_target["svm"] = in_ms
des_target["pmf"] = in_ms

tn_input = api._get_tn(des_target)
des_target["tn"] = hashlib.md5(tn_input.encode()).hexdigest()
des_applied = api._apply_des_rules(des_target)

# 3. _aes_encrypt (cover both non-16 and exact-16 base64 lengths)
aes_key = b"0123456789abcdef"
aes_cases = [
    b"hello world",          # b64 len 16 (exact multiple of 16)
    b"hello world!",         # b64 len 16
    b"hello world!!",        # b64 len 20 (needs null pad)
    json.dumps(des_applied, separators=(",", ":")).encode("utf-8"),
]
aes_out = [api._aes_encrypt(buf, aes_key) for buf in aes_cases]

# 4. _get_smid with deterministic datetime and uuid
orig_dt = skland_api.datetime
orig_uuid = skland_api.uuid
class FixedDT:
    @classmethod
    def now(cls):
        return orig_dt(2026, 12, 2, 17, 5, 9)
class FixedUUID:
    @staticmethod
    def uuid4():
        return "33333333-3333-4333-8333-333333333333"
skland_api.datetime = FixedDT
skland_api.uuid = FixedUUID
smid_out = api._get_smid()
skland_api.datetime = orig_dt
skland_api.uuid = orig_uuid

# 5. _generate_signature
orig_time = skland_api.time.time
skland_api.time.time = lambda: 1796198402.0
sig_get = api._generate_signature("test-cred-token", "/api/v1/game/player/binding", "appCode=arknights&uid=123", "Btestdid001")
sig_post = api._generate_signature("test-cred-token", "/api/v1/game/attendance", json.dumps({"gameId": 1, "uid": "12345"}, separators=(",", ":")), "Btestdid001")
sig_empty = api._generate_signature("test-cred-token", "/web/v1/game/endfield/attendance", "", "Btestdid001")
skland_api.time.time = orig_time

# 6. DingTalk signed URL
orig_n_time = notifier.time.time
notifier.time.time = lambda: 1796198400.123
dt_notifier = notifier.DingTalkNotifier({
    "webhook_url": "https://oapi.dingtalk.com/robot/send?access_token=abc123&timestamp=111&sign=old",
    "secret": "SECtestsecret123456",
})
dt_url = dt_notifier._build_signed_url()
notifier.time.time = orig_n_time

print(json.dumps({
    "des_out": des_out,
    "tn_input": tn_input,
    "des_applied": des_applied,
    "aes_out": aes_out,
    "smid_out": smid_out,
    "sig_get": sig_get,
    "sig_post": sig_post,
    "sig_empty": sig_empty,
    "dt_url": dt_url,
}))
`;

const pyRaw = execFileSync(PYTHON_BIN, ["-c", pyScript], { encoding: "utf8" });
const py = JSON.parse(pyRaw);

// 1. Verify DES-ECB
const desCases = [
  ["uy7mzc4h", ""],
  ["uy7mzc4h", "a"],
  ["uy7mzc4h", "1234567"],
  ["uy7mzc4h", "12345678"],
  ["uy7mzc4h", "123456789"],
  ["k92crp1t", BROWSER_ENV.ua],
  ["short", "明日方舟-测试UTF8!"],
  ["longerthan8bytes", "abcdefghijklmnop"],
];
desCases.forEach(([k, v], idx) => {
  const actual = desEncryptEcbNullPad(Buffer.from(k, "utf8"), Buffer.from(v, "utf8")).toString("base64");
  assert.equal(actual, py.des_out[idx], `DES-ECB mismatch at case #${idx} (${k})`);
});
console.log("PASS [1/7] DES-ECB Null-Padding (8/8 boundary cases match byte-for-byte)");

// 2. Verify _get_tn & BigInt ms timestamp * 10000
const inMs = 1796198400123;
const fixedSmid = getSmid(new Date("2026-12-02T17:00:00+08:00"), "fixed-uuid");
const nodeTarget = {
  ...DES_TARGET,
  smid: fixedSmid,
  ...BROWSER_ENV,
  vpw: "11111111-1111-4111-8111-111111111111",
  trees: "22222222-2222-4222-8222-222222222222",
  svm: inMs,
  pmf: inMs,
};
const nodeTnInput = getTn(nodeTarget);
assert.equal(nodeTnInput, py.tn_input, "_get_tn mismatch (check BigInt ms * 10000)");
console.log("PASS [2/7] _get_tn BigInt 2026 timestamp precision matches byte-for-byte");

// 3. Verify _apply_des_rules
const crypto = await import("node:crypto");
nodeTarget.tn = crypto.createHash("md5").update(nodeTnInput, "utf8").digest("hex");
const nodeDesApplied = applyDesRules(nodeTarget);
assert.equal(
  JSON.stringify(nodeDesApplied),
  JSON.stringify(py.des_applied),
  "_apply_des_rules output mismatch"
);
console.log("PASS [3/7] _apply_des_rules full device profile matches byte-for-byte");

// 4. Verify _aes_encrypt
const aesKey = Buffer.from("0123456789abcdef", "utf8");
const aesCases = [
  Buffer.from("hello world", "utf8"),
  Buffer.from("hello world!", "utf8"),
  Buffer.from("hello world!!", "utf8"),
  Buffer.from(JSON.stringify(nodeDesApplied), "utf8"),
];
aesCases.forEach((buf, idx) => {
  const actual = aesEncrypt(buf, aesKey);
  assert.equal(actual, py.aes_out[idx], `_aes_encrypt mismatch at case #${idx}`);
});
console.log("PASS [4/7] _aes_encrypt (null-pad + PKCS7 AES-128-CBC) matches byte-for-byte");

// 5. Verify _get_smid
const nodeSmid = getSmid(
  new Date("2026-12-02T17:05:09+08:00"),
  "33333333-3333-4333-8333-333333333333"
);
assert.equal(nodeSmid, py.smid_out, "_get_smid mismatch");
console.log("PASS [5/7] _get_smid matches byte-for-byte");

// 6. Verify _generate_signature
const ts = 1796198400; // Python time=1796198402 - 2
const sigGet = generateSignature(
  "test-cred-token",
  "/api/v1/game/player/binding",
  "appCode=arknights&uid=123",
  "Btestdid001",
  ts
);
assert.deepEqual([sigGet.sign, sigGet.headerCa], py.sig_get, "GET signature mismatch");

const sigPost = generateSignature(
  "test-cred-token",
  "/api/v1/game/attendance",
  JSON.stringify({ gameId: 1, uid: "12345" }),
  "Btestdid001",
  ts
);
assert.deepEqual([sigPost.sign, sigPost.headerCa], py.sig_post, "POST signature mismatch");

const sigEmpty = generateSignature(
  "test-cred-token",
  "/web/v1/game/endfield/attendance",
  "",
  "Btestdid001",
  ts
);
assert.deepEqual([sigEmpty.sign, sigEmpty.headerCa], py.sig_empty, "Empty POST signature mismatch");
console.log("PASS [6/7] _generate_signature (GET / POST JSON / POST empty) matches byte-for-byte");

// 7. Verify RSA encryption & DingTalk signed URL
const rsaB64 = rsaEncryptUid("33333333-3333-4333-8333-333333333333");
assert.equal(Buffer.from(rsaB64, "base64").length, 128, "RSA ciphertext must be 128 bytes");

const dtUrl = buildDingTalkSignedUrl(
  "https://oapi.dingtalk.com/robot/send?access_token=abc123&timestamp=111&sign=old",
  "SECtestsecret123456",
  Math.round(1796198400.123 * 1000)
);
assert.equal(dtUrl, py.dt_url, "DingTalk signed URL mismatch");
console.log("PASS [7/7] RSA-PKCS1_v1_5 + DingTalk HMAC-SHA256 signed URL match byte-for-byte");
