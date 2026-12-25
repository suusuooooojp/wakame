"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("path");

const serverYt = require("../server/youtube.js");
const security = require("../server/security.js");
const app = require("../server.js");

function request(server, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const headers = { ...(options.headers || {}) };
    const bodyText = options.body !== undefined ? String(options.body) : null;
    if (bodyText !== null && headers["Content-Length"] === undefined) {
      headers["Content-Length"] = Buffer.byteLength(bodyText);
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: addr.port,
        path: reqPath,
        method: options.method || "GET",
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on("error", reject);
    if (bodyText !== null) {
      req.write(bodyText);
    }
    req.end();
  });
}

function extractCookieValue(setCookieHeaders, name) {
  const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders].filter(Boolean);
  for (const header of arr) {
    const firstPart = String(header).split(";")[0];
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  return null;
}

test("extractChannels returns primary owner when author.id is present", () => {
  const channels = serverYt.extractChannels({
    secondary_info: {
      owner: {
        author: {
          id: "UC123456",
          name: "Test Channel",
          thumbnails: [{ url: "https://example.com/icon.png" }],
        },
        subscriber_count: { text: "1.2万人" },
      },
    },
  });
  assert.deepEqual(channels, [
    {
      id: "UC123456",
      name: "Test Channel",
      icon: "https://example.com/icon.png",
      subsc: "1.2万人",
    },
  ]);
});

test("normalizeWatchNextFeed handles empty or mixed feed items", () => {
  assert.deepEqual(serverYt.normalizeWatchNextFeed(null), []);
  const items = serverYt.normalizeWatchNextFeed([
    { type: "CompactVideo", id: "abc123" },
    { type: "LockupView", content_type: "PLAYLIST", content_id: "pl1", metadata: { title: { text: "My List" } } },
    { type: "LockupView", content_type: "PLAYLIST", content_id: "RD123" },
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "abc123");
  assert.equal(items[1].type, "Playlist");
  assert.equal(items[1].id, "pl1");
});

test("security helpers validate passcodes, session tokens, escaping, and view paths", (t) => {
  const prevPasscode = process.env.LOGIN_PASSCODE;
  t.after(() => {
    if (prevPasscode === undefined) {
      delete process.env.LOGIN_PASSCODE;
    } else {
      process.env.LOGIN_PASSCODE = prevPasscode;
    }
    security.resetClaimedPasscodeForTest();
  });

  // First-run passcode claim when LOGIN_PASSCODE is unset
  delete process.env.LOGIN_PASSCODE;
  security.resetClaimedPasscodeForTest();
  assert.equal(security.verifyPasscode(""), false);
  assert.equal(security.verifyPasscode("x".repeat(257)), false);
  assert.equal(security.verifyPasscode("first-pass-123"), true);
  assert.equal(security.verifyPasscode("first-pass-123"), true);
  assert.equal(security.verifyPasscode("wrong-pass"), false);

  // Explicit env LOGIN_PASSCODE overrides claim
  process.env.LOGIN_PASSCODE = "env-secret-999";
  assert.equal(security.verifyPasscode("first-pass-123"), false);
  assert.equal(security.verifyPasscode("env-secret-999"), true);

  // Session token creation & tamper detection
  const userToken = security.createSessionToken("user");
  const verified = security.verifySessionToken(userToken);
  assert.ok(verified);
  assert.equal(verified.role, "user");

  const guestToken = security.createSessionToken("guest");
  assert.equal(security.verifySessionToken(guestToken).role, "guest");
  assert.equal(security.verifySessionToken(userToken + "tamper"), null);
  assert.equal(security.verifySessionToken("invalid"), null);

  // Output escaping & URL safety
  assert.equal(security.escapeHtml(`<script>"'&`), "&lt;script&gt;&quot;&#39;&amp;");
  const escapedJson = security.safeJson({ x: "</script><img src=x>&\u2028" });
  assert.equal(escapedJson.includes("<"), false);
  assert.equal(escapedJson.includes(">"), false);
  assert.equal(escapedJson.includes("&"), false);
  assert.equal(escapedJson.includes("\u2028"), false);
  assert.equal(security.safeHttpUrl("javascript:alert(1)"), "");
  assert.equal(security.safeHttpUrl("https://example.com/path?a=1"), "https://example.com/path?a=1");

  // ID & view path traversal guards
  assert.equal(security.isValidVideoId("dQw4w9WgXcQ"), true);
  assert.equal(security.isValidVideoId("bad!id"), false);
  assert.equal(security.isValidStrictId("chess"), true);
  assert.equal(security.isValidStrictId("../server"), false);
  assert.equal(security.isValidYouTubeRefId("UC123_abc-def"), true);
  assert.equal(security.isValidYouTubeRefId("../etc"), false);

  const viewsRoot = path.join(__dirname, "../views");
  assert.equal(security.resolveSafeView(viewsRoot, "game", "home"), "game/home");
  assert.equal(security.resolveSafeView(viewsRoot, "game", "../error"), null);
  assert.equal(security.resolveSafeView(viewsRoot, "game", "nonexistent_game_xyz"), null);
});

test("security SSRF helpers block private IPs, internal hostnames, credentials, and DNS rebinding", async () => {
  for (const ip of [
    "127.0.0.1",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.5.4",
    "192.168.1.10",
    "100.64.0.1",
    "169.254.169.254",
    "::1",
    "::",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "64:ff9b::10.0.0.1",
  ]) {
    assert.equal(security.isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }
  assert.equal(security.isPrivateOrReservedIp("93.184.216.34"), false);
  assert.equal(security.isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946"), false);

  for (const host of [
    "localhost",
    "sub.localhost",
    "metadata",
    "service.internal",
    "printer.local",
    "2130706433",
    "0x7f000001",
  ]) {
    assert.equal(security.isDisallowedHostname(host), true, `Expected host ${host} to be blocked`);
  }

  await assert.rejects(() => security.validateExternalHttpUrl("file:///etc/passwd", { resolveDns: false }));
  await assert.rejects(() => security.validateExternalHttpUrl("http://user:pass@example.com/", { resolveDns: false }));
  await assert.rejects(() => security.validateExternalHttpUrl("http://169.254.169.254/latest/meta-data/", { resolveDns: false }));
  await assert.rejects(() =>
    security.validateExternalHttpUrl("https://rebind.example.com/", {
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    })
  );

  const ok = await security.validateExternalHttpUrl("https://example.com/page", {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.equal(ok.url.href, "https://example.com/page");
});

test("Express auth guard, signed sessions, SSRF, path traversal, and core pages", async (t) => {
  const prevPasscode = process.env.LOGIN_PASSCODE;
  delete process.env.LOGIN_PASSCODE;
  security.resetClaimedPasscodeForTest();

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(async () => {
    if (prevPasscode === undefined) {
      delete process.env.LOGIN_PASSCODE;
    } else {
      process.env.LOGIN_PASSCODE = prevPasscode;
    }
    security.resetClaimedPasscodeForTest();
    await new Promise((resolve) => server.close(resolve));
  });

  // Unauthenticated HTML navigation redirects to /login
  const unauthWkt = await request(server, "/wkt", {
    headers: { Accept: "text/html" },
  });
  assert.equal(unauthWkt.status, 302);
  assert.equal(unauthWkt.headers.location, "/login");

  // Unauthenticated API fetch returns 401 JSON
  const unauthApi = await request(server, "/wkt/back/trend", {
    headers: { Accept: "application/json" },
  });
  assert.equal(unauthApi.status, 401);
  assert.deepEqual(JSON.parse(unauthApi.body), { error: "login required" });

  // Forged legacy cookie and tampered session cookie are rejected
  const forgedWkt = await request(server, "/wkt", {
    headers: { Accept: "text/html", Cookie: "loginok=ok" },
  });
  assert.equal(forgedWkt.status, 302);
  assert.equal(forgedWkt.headers.location, "/login");

  const forgedApi = await request(server, "/wkt/back/trend", {
    headers: { Accept: "application/json", Cookie: "loginok=ok; wkt_session=bad.sig" },
  });
  assert.equal(forgedApi.status, 401);

  // Login page is publicly accessible
  const loginRes = await request(server, "/login", {
    headers: { Accept: "text/html" },
  });
  assert.equal(loginRes.status, 200);
  assert.match(loginRes.body, /統合学習支援ポータル/);

  // Cross-origin POST /login is rejected
  const crossSiteLogin = await request(server, "/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example",
    },
    body: JSON.stringify({ mode: "guest" }),
  });
  assert.equal(crossSiteLogin.status, 403);

  // Passcode login: claim on first run, reject wrong passcode, accept matching, logout clears cookie
  const addr = server.address();
  const originHeader = `http://127.0.0.1:${addr.port}`;
  const claimRes = await request(server, "/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: originHeader,
    },
    body: JSON.stringify({ mode: "passcode", passcode: "secret-code-1" }),
  });
  assert.equal(claimRes.status, 200);
  const claimedToken = extractCookieValue(claimRes.headers["set-cookie"], security.SESSION_COOKIE_NAME);
  assert.ok(claimedToken);

  const wrongPassRes = await request(server, "/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: originHeader,
    },
    body: JSON.stringify({ mode: "passcode", passcode: "wrong-code" }),
  });
  assert.equal(wrongPassRes.status, 401);

  const logoutRes = await request(server, "/logout", {
    method: "POST",
    headers: {
      Origin: originHeader,
      Cookie: `${security.SESSION_COOKIE_NAME}=${claimedToken}`,
    },
  });
  assert.equal(logoutRes.status, 200);
  assert.match(String(logoutRes.headers["set-cookie"]), /Max-Age=0/);

  // Guest login over HTTPS proxy header emits SameSite=None; Secure; Partitioned; HttpOnly
  const guestHttpsRes = await request(server, "/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-Proto": "https",
      Origin: originHeader,
    },
    body: JSON.stringify({ mode: "guest" }),
  });
  assert.equal(guestHttpsRes.status, 200);
  const httpsSetCookie = String(guestHttpsRes.headers["set-cookie"]);
  assert.match(httpsSetCookie, /HttpOnly/);
  assert.match(httpsSetCookie, /SameSite=None/);
  assert.match(httpsSetCookie, /Secure/);
  assert.match(httpsSetCookie, /Partitioned/);

  // Guest login over plain HTTP emits SameSite=Lax; HttpOnly
  const guestRes = await request(server, "/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: originHeader,
    },
    body: JSON.stringify({ mode: "guest" }),
  });
  assert.equal(guestRes.status, 200);
  const httpSetCookie = String(guestRes.headers["set-cookie"]);
  assert.match(httpSetCookie, /HttpOnly/);
  assert.match(httpSetCookie, /SameSite=Lax/);

  const sessionToken = extractCookieValue(guestRes.headers["set-cookie"], security.SESSION_COOKIE_NAME);
  assert.ok(sessionToken);

  const authHeaders = {
    Accept: "text/html",
    Cookie: `${security.SESSION_COOKIE_NAME}=${sessionToken}`,
  };

  // Core routes render 200 HTML with baseline security headers
  for (const route of ["/wkt", "/app", "/game", "/tools", "/other", "/wakams", "/blog/b/wkthelp"]) {
    const res = await request(server, route, { headers: authHeaders });
    assert.equal(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.equal(res.headers["x-powered-by"], undefined);
  }

  // Unknown route returns 404 HTML
  const notFound = await request(server, "/this-route-does-not-exist", {
    headers: authHeaders,
  });
  assert.equal(notFound.status, 404);
  assert.match(notFound.body, /404 Not found/);

  // Path traversal & strict ID validation rejections
  for (const badPath of [
    "/game/games/..%2f..%2fserver",
    "/tools/tool/..%2f..%2ferror",
    "/other/sia/LICENSE",
    "/blog/n/blog/..",
    "/blog/n/..%2f..%2ferror",
  ]) {
    const res = await request(server, badPath, { headers: authHeaders });
    assert.ok(
      res.status === 400 || res.status === 404,
      `Expected 400 or 404 for traversal path ${badPath}, got ${res.status}`
    );
  }

  for (const badIdPath of ["/wkt/watch/bad!id", "/wkt/back/nextvideo/bad!id"]) {
    const res = await request(server, badIdPath, { headers: authHeaders });
    assert.equal(res.status, 400, `Expected 400 for invalid ID ${badIdPath}, got ${res.status}`);
  }

  // SSRF endpoint rejections
  const ssrfGetHtml = await request(
    server,
    `/tools/html/gethtml/${encodeURIComponent("http://127.0.0.1:3000/")}`,
    { headers: authHeaders }
  );
  assert.equal(ssrfGetHtml.status, 400);

  const ssrfGet = await request(
    server,
    `/tools/html/get/${encodeURIComponent("http://169.254.169.254/latest/meta-data/")}`,
    { headers: authHeaders }
  );
  assert.equal(ssrfGet.status, 400);

  const ssrfInvCheck = await request(server, "/tools/inv/check", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: originHeader,
      Cookie: `${security.SESSION_COOKIE_NAME}=${sessionToken}`,
    },
    body: JSON.stringify({ urls: ["http://127.0.0.1:8080"] }),
  });
  assert.equal(ssrfInvCheck.status, 200);
  const invBody = JSON.parse(ssrfInvCheck.body);
  assert.equal(invBody.successUrls.length, 0);
  assert.equal(invBody.errorUrls.length, 1);
  assert.match(invBody.errorUrls[0].reason, /プライベート|許可されていません/);
});
