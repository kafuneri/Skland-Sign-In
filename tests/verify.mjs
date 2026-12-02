/**
 * End-to-end integration test covering:
 * - Auth enforcement (503 unconfigured, 401 wrong password, HttpOnly cookie, Cache-Control: no-store)
 * - Encrypted Blob config storage + Phase 2 field preservation
 * - Full Skland sign-in flow (Arknights + Endfield multi-role + already-signed + failure)
 * - 8 HTTP notification channels via local mock HTTP server
 * - Cron verification (CRON_SECRET, window check, idempotency, retry-only failed accounts)
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tempBlobDir = await fs.mkdtemp(path.join(os.tmpdir(), "skland-test-blob-"));
process.env.LOCAL_BLOB_DIR = tempBlobDir;
delete process.env.ADMIN_PASSWORD;
delete process.env.CONFIG_ENCRYPT_KEY;
delete process.env.CRON_SECRET;

const authRoute = await import("../cloud-functions/api/auth.js");
const configRoute = await import("../cloud-functions/api/config.js");
const signInRoute = await import("../cloud-functions/api/sign-in.js");
const logsRoute = await import("../cloud-functions/api/logs.js");
const cronRoute = await import("../cloud-functions/api/cron/sign-in.js");
const { verifyCronAccess } = await import("../cloud-functions/_lib/auth.js");

const SERVER_CTX = { region: "ap-guangzhou", requestId: "test-req-1" };

function makeCtx(url, init = {}, env = {}) {
  const req = new Request(url, init);
  return { request: req, env, params: {}, server: SERVER_CTX };
}

// Start local HTTP mock server for Skland + 8 HTTP notifiers
const captured = {
  sklandCalls: [],
  notifiers: {},
};
let failAccount2 = true;

const mockServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const rawBody = Buffer.concat(chunks).toString("utf8");
  const u = new URL(req.url, "http://127.0.0.1");
  const targetHost = req.headers["x-mock-host"] || "";

  res.setHeader("Content-Type", "application/json");

  // Skland API mock endpoints
  if (targetHost === "fp-it.portal101.cn" && u.pathname === "/deviceprofile/v4") {
    captured.sklandCalls.push("did");
    res.end(JSON.stringify({ code: 1100, detail: { deviceId: "mockdid123456" } }));
    return;
  }
  if (targetHost === "as.hypergryph.com" && u.pathname === "/user/oauth2/v2/grant") {
    const body = JSON.parse(rawBody);
    captured.sklandCalls.push(`grant:${body.token}`);
    res.end(JSON.stringify({ status: 0, data: { code: `code-${body.token}` } }));
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/web/v1/user/auth/generate_cred_by_code") {
    const body = JSON.parse(rawBody);
    const credToken = body.code === "code-token-acc1" ? "cred-acc1" : "cred-acc2";
    res.end(JSON.stringify({ code: 0, data: { token: `sign-${credToken}`, cred: credToken } }));
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/api/v1/game/player/binding") {
    const cred = req.headers.cred;
    assert.ok(req.headers.sign && req.headers.timestamp && req.headers.did, "Missing signed headers");
    if (cred === "cred-acc1") {
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            list: [
              {
                appCode: "arknights",
                bindingList: [
                  { gameName: "明日方舟", nickName: "博士A", channelName: "官服", uid: "10001", gameId: 1 },
                ],
              },
              {
                appCode: "endfield",
                bindingList: [
                  {
                    gameName: "终末地",
                    nickName: "管理员A",
                    channelName: "官服",
                    uid: "20001",
                    gameId: 3,
                    roles: [
                      { nickname: "管理员A1", roleId: "r1", serverId: "1" },
                      { nickname: "管理员A2", roleId: "r2", serverId: "1" },
                    ],
                  },
                ],
              },
            ],
          },
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        code: 0,
        data: {
          list: [
            {
              appCode: "endfield",
              bindingList: [
                {
                  gameName: "终末地",
                  nickName: "管理员B",
                  channelName: "B服",
                  uid: "20002",
                  gameId: 3,
                  roles: [{ nickname: "管理员B1", roleId: "rb1", serverId: "2" }],
                },
              ],
            },
          ],
        },
      })
    );
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/api/v1/game/attendance") {
    res.end(
      JSON.stringify({
        code: 0,
        data: { awards: [{ resource: { name: "龙门币" }, count: 500 }] },
      })
    );
    return;
  }
  if (targetHost === "zonai.skland.com" && u.pathname === "/web/v1/game/endfield/attendance") {
    const roleHeader = req.headers["sk-game-role"];
    if (roleHeader === "3_r1_1") {
      res.end(
        JSON.stringify({
          code: 0,
          data: {
            awardIds: [{ id: "aw1" }],
            resourceInfoMap: { aw1: { name: "折金票", count: 1000 } },
          },
        })
      );
      return;
    }
    if (roleHeader === "3_r2_1") {
      res.end(JSON.stringify({ code: 10001, message: "请勿重复签到" }));
      return;
    }
    if (roleHeader === "3_rb1_2") {
      if (failAccount2) {
        res.end(JSON.stringify({ code: 1903, message: "模拟偶发风控" }));
      } else {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              awardIds: [{ id: "aw2" }],
              resourceInfoMap: { aw2: { name: "高级作战记录", count: 2 } },
            },
          })
        );
      }
      return;
    }
  }

  // 8 HTTP Notifiers mock endpoints
  if (u.pathname.startsWith("/notify/")) {
    const channel = u.pathname.split("/")[2];
    captured.notifiers[channel] = captured.notifiers[channel] || [];
    captured.notifiers[channel].push({
      method: req.method,
      path: u.pathname + u.search,
      headers: req.headers,
      body: rawBody,
    });
    if (channel === "bark" || channel === "serverchan" || channel === "serverchan3") {
      res.end(JSON.stringify({ code: 0, message: "ok" }));
    } else if (channel === "wecom" || channel === "dingtalk") {
      res.end(JSON.stringify({ errcode: 0, errmsg: "ok" }));
    } else if (channel === "telegram") {
      res.end(JSON.stringify({ ok: true }));
    } else if (channel === "onebot") {
      res.end(JSON.stringify({ status: "ok", retcode: 0 }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: `Unmocked ${targetHost}${u.pathname}` }));
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBase = `http://127.0.0.1:${mockPort}`;

// Route external HTTPS calls from SklandAPI & hard-coded notifier domains into mockServer
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const parsed = new URL(String(url));
  let rewritePath = null;
  if (
    parsed.hostname === "fp-it.portal101.cn" ||
    parsed.hostname === "as.hypergryph.com" ||
    parsed.hostname === "zonai.skland.com"
  ) {
    rewritePath = parsed.pathname + parsed.search;
  } else if (parsed.hostname === "sctapi.ftqq.com") {
    rewritePath = "/notify/serverchan" + parsed.pathname;
  } else if (parsed.hostname.endsWith(".push.ft07.com")) {
    rewritePath = "/notify/serverchan3" + parsed.pathname;
  }

  if (rewritePath) {
    const headers = new Headers(init.headers || {});
    headers.set("x-mock-host", parsed.hostname);
    return origFetch(`${mockBase}${rewritePath}`, { ...init, headers });
  }
  return origFetch(url, init);
};

try {
  // 1. Unconfigured ADMIN_PASSWORD -> 503
  const authUnconf = await authRoute.onRequestGet(makeCtx("https://example.edgeone.cool/api/auth"));
  assert.equal(authUnconf.status, 200);
  assert.equal((await authUnconf.json()).configured, false);

  const cfg503 = await configRoute.onRequestGet(makeCtx("https://example.edgeone.cool/api/config"));
  assert.equal(cfg503.status, 503);
  assert.equal(cfg503.headers.get("cache-control"), "no-store");
  console.log("PASS [1/6] Unconfigured ADMIN_PASSWORD blocked with 503 + no-store");

  // 2. Wrong password -> 401; Right password -> 200 + HttpOnly Cookie
  const env = {
    LOCAL_BLOB_DIR: tempBlobDir,
    ADMIN_PASSWORD: "SuperSecretAdmin!2026",
    CRON_SECRET: "CronToken!999",
  };
  const badLogin = await authRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/auth",
      { method: "POST", body: JSON.stringify({ password: "wrong" }) },
      env
    )
  );
  assert.equal(badLogin.status, 401);

  const goodLogin = await authRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/auth",
      { method: "POST", body: JSON.stringify({ password: env.ADMIN_PASSWORD }) },
      env
    )
  );
  assert.equal(goodLogin.status, 200);
  const setCookie = goodLogin.headers.get("set-cookie");
  assert.ok(setCookie.includes("skland_session=") && setCookie.includes("HttpOnly") && setCookie.includes("Secure"));
  const cookiePair = setCookie.split(";")[0];
  console.log("PASS [2/6] Login gate (401 on bad pw, 200 + HttpOnly/Secure cookie on good pw)");

  // 3. Save YAML with all 8 HTTP notifiers + Phase 2 channels, verify encryption on disk & lossless form merge
  const testYaml = `
log_level: "info"
RANDOM_SLEEP_SECS_RANGE: 0
DID_RETRY_COUNT: 2
DID_RETRY_INTERVAL_SECS: 5
edgeone:
  cron_window: "06:45-08:30"
users:
  - nickname: "大号"
    token: "token-acc1"
    game_type: 0
  - nickname: "小号"
    token: "token-acc2"
    game_type: 2
notify:
  email:
    smtp_host: "smtp.qq.com"
    username: "user@qq.com"
  qmsg:
    key: "legacy-qmsg-key"
  wechat_mp:
    app_id: "wx123456"
  bark:
    key: "bark-key-1"
    base_url: "${mockBase}/notify/bark"
  serverchan:
    send_key: "SCT12345"
  serverchan3:
    send_key: "sctp123tABCDEF"
  wecom:
    webhook_url: "${mockBase}/notify/wecom/send"
  dingtalk:
    webhook_url: "${mockBase}/notify/dingtalk/send?access_token=abc"
    secret: "SECdingtalk"
  telegram:
    bot_token: "12345:tg-token"
    chat_id: "998877"
    base_url: "${mockBase}/notify/telegram"
  onebot:
    url: "${mockBase}/notify/onebot"
    access_token: "ob-secret"
    private_ids:
      - 111222
    group_ids:
      - 333444
  custom_webhook:
    url: "${mockBase}/notify/custom"
    method: "POST"
    headers:
      X-Custom: "yes"
    body_template:
      msg: "{{message}}"
`;

  const putYamlResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ yaml: testYaml }),
      },
      env
    )
  );
  assert.equal(putYamlResp.status, 200);

  // Check encrypted Blob file does NOT expose plaintext token
  const rawBlobFile = await fs.readFile(path.join(tempBlobDir, "config/config.enc"), "utf8");
  assert.ok(!rawBlobFile.includes("token-acc1") && !rawBlobFile.includes("SECdingtalk"), "Blob must be encrypted");

  // Simulate WebUI form save without Phase 2 fields -> must preserve email/qmsg/wechat_mp
  const curCfg = (
    await (
      await configRoute.onRequestGet(
        makeCtx("https://example.edgeone.cool/api/config", { headers: { cookie: cookiePair } }, env)
      )
    ).json()
  ).config;

  const formSaveObj = structuredClone(curCfg);
  delete formSaveObj.notify.email;
  delete formSaveObj.notify.qmsg;
  delete formSaveObj.notify.wechat_mp;

  const putFormResp = await configRoute.onRequestPut(
    makeCtx(
      "https://example.edgeone.cool/api/config",
      {
        method: "PUT",
        headers: { cookie: cookiePair },
        body: JSON.stringify({ config: formSaveObj }),
      },
      env
    )
  );
  const afterForm = await putFormResp.json();
  assert.equal(afterForm.config.notify.email.smtp_host, "smtp.qq.com");
  assert.equal(afterForm.config.notify.qmsg.key, "legacy-qmsg-key");
  assert.equal(afterForm.config.notify.wechat_mp.app_id, "wx123456");
  console.log("PASS [3/6] Blob AES-256-GCM encryption + Phase 2 field preservation verified");

  // 4. Trigger Cron primary run (acc1 succeeds incl. Arknights + Endfield + already-signed; acc2 fails)
  const badCron = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: "wrong" }) },
      env
    )
  );
  assert.equal(badCron.status, 403);

  const primaryResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: env.CRON_SECRET }) },
      env
    )
  );
  assert.equal(primaryResp.status, 200);
  const primaryData = await primaryResp.json();
  assert.equal(primaryData.ok, true);
  assert.equal(primaryData.skipped, false);
  assert.equal(primaryData.region, "ap-guangzhou");
  assert.equal(primaryData.completedAll, false);
  assert.ok(primaryData.message.includes("龙门币x500"));
  assert.ok(primaryData.message.includes("折金票x1000"));
  assert.ok(primaryData.message.includes("终末地: 已签"));
  assert.ok(primaryData.message.includes("模拟偶发风控"));

  // Verify all 8 HTTP notifiers received calls + 3 Phase 2 marked skipped
  for (const ch of ["bark", "serverchan", "serverchan3", "wecom", "dingtalk", "telegram", "onebot", "custom"]) {
    assert.ok(captured.notifiers[ch]?.length >= 1, `Notifier ${ch} was not invoked`);
  }
  assert.equal(captured.notifiers.onebot.length, 2, "OneBot should send 1 private + 1 group");
  assert.ok(captured.notifiers.dingtalk[0].path.includes("sign="), "DingTalk must include sign query param");
  assert.equal(primaryData.notifyResults.filter((r) => r.skipped).length, 3);
  console.log("PASS [4/6] Full sign-in flow + all 8 HTTP notifiers verified");

  // 5. Trigger Cron retry run (acc2 succeeds now; acc1 must NOT be re-signed)
  captured.sklandCalls.length = 0;
  failAccount2 = false;

  const retryResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "retry", secret: env.CRON_SECRET }) },
      env
    )
  );
  const retryData = await retryResp.json();
  assert.equal(retryData.ok, true);
  assert.equal(retryData.skipped, false);
  assert.equal(retryData.completedAll, true);
  assert.ok(
    !captured.sklandCalls.includes("grant:token-acc1") &&
      captured.sklandCalls.includes("grant:token-acc2"),
    "Retry mode must only retry failed accounts"
  );

  // Second primary run same day must be idempotently skipped
  const dupResp = await cronRoute.onRequestPost(
    makeCtx(
      "https://example.edgeone.cool/api/cron/sign-in",
      { method: "POST", body: JSON.stringify({ mode: "primary", secret: env.CRON_SECRET }) },
      env
    )
  );
  const dupData = await dupResp.json();
  assert.equal(dupData.skipped, true);
  assert.equal(dupData.reason, "already_completed");
  console.log("PASS [5/6] Retry-only failed account & same-day idempotency verified");

  // 6. Verify logs route + window check when CRON_SECRET unset
  const logsResp = await logsRoute.onRequestGet(
    makeCtx("https://example.edgeone.cool/api/logs", { headers: { cookie: cookiePair } }, env)
  );
  assert.equal(logsResp.status, 200);
  assert.equal(logsResp.headers.get("cache-control"), "no-store");
  const logsData = await logsResp.json();
  assert.equal(logsData.history.length, 2);
  assert.equal(logsData.daily.completedAll, true);

  const inWin = verifyCronAccess(
    makeCtx("https://example.edgeone.cool/api/cron/sign-in", { method: "POST" }, {}),
    {},
    "06:45-08:30",
    new Date("2026-12-02T07:00:00+08:00")
  );
  assert.equal(inWin.ok, true);

  const outWin = verifyCronAccess(
    makeCtx("https://example.edgeone.cool/api/cron/sign-in", { method: "POST" }, {}),
    {},
    "06:45-08:30",
    new Date("2026-12-02T14:00:00+08:00")
  );
  assert.equal(outWin.ok, false);
  assert.equal(outWin.status, 403);
  console.log("PASS [6/6] Logs API, no-store headers, and Cron time-window guard verified");
} finally {
  globalThis.fetch = origFetch;
  mockServer.close();
  await fs.rm(tempBlobDir, { recursive: true, force: true });
}
