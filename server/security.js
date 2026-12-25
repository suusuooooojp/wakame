"use strict";
const fs = require("fs");
const path = require("path");
const net = require("net");
const dns = require("dns");
const crypto = require("crypto");
const axios = require("axios");

const SESSION_COOKIE_NAME = "wkt_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RUNTIME_SESSION_SECRET = crypto.randomBytes(32).toString("hex");

// In-memory first-run passcode claim when LOGIN_PASSCODE is not configured via env
let claimedPasscodeHash = null;
let claimedPasscodeSalt = null;

function getSessionSecret() {
  const envSecret = process.env.SESSION_SECRET;
  if (typeof envSecret === "string" && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  return RUNTIME_SESSION_SECRET;
}

function constantTimeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Burn comparable time before returning false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPasscode(submittedPasscode) {
  if (typeof submittedPasscode !== "string" || submittedPasscode.length === 0 || submittedPasscode.length > 256) {
    return false;
  }

  const configured = process.env.LOGIN_PASSCODE;
  if (typeof configured === "string" && configured.length > 0) {
    return constantTimeEqualString(submittedPasscode, configured);
  }

  // First-run passcode claim: first non-empty passcode submitted claims this instance
  if (!claimedPasscodeHash) {
    claimedPasscodeSalt = crypto.randomBytes(16).toString("hex");
    claimedPasscodeHash = crypto.scryptSync(submittedPasscode, claimedPasscodeSalt, 32);
    return true;
  }

  const candidate = crypto.scryptSync(submittedPasscode, claimedPasscodeSalt, 32);
  return crypto.timingSafeEqual(candidate, claimedPasscodeHash);
}

function resetClaimedPasscodeForTest() {
  claimedPasscodeHash = null;
  claimedPasscodeSalt = null;
}

function createSessionToken(role = "guest") {
  const safeRole = role === "user" ? "user" : "guest";
  const now = Date.now();
  const payload = {
    role: safeRole,
    iat: now,
    exp: now + SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString("hex"),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${sig}`;
}

function verifySessionToken(token) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");

  if (!constantTimeEqualString(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) {
      return null;
    }
    if (parsed.role !== "user" && parsed.role !== "guest") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isHttpsRequest(req) {
  if (req.secure) return true;
  const forwarded = String(req.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  return forwarded === "https";
}

function buildSessionCookieHeader(token, isHttps) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
  ];
  if (isHttps) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  return parts.join("; ");
}

function buildClearSessionCookieHeader(isHttps) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
  ];
  if (isHttps) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  return parts.join("; ");
}

function isValidVideoId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

function isValidStrictId(id, maxLen = 64) {
  return typeof id === "string" && id.length >= 1 && id.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isValidYouTubeRefId(id, maxLen = 100) {
  return (
    typeof id === "string" &&
    id.length >= 1 &&
    id.length <= maxLen &&
    !id.includes("..") &&
    !id.includes("/") &&
    !id.includes("\\") &&
    /^[a-zA-Z0-9_@.-]+$/.test(id)
  );
}

function resolveSafeView(viewsRoot, subdir, name) {
  if (!isValidStrictId(name, 64)) return null;
  const baseDir = path.resolve(viewsRoot, subdir);
  const resolved = path.resolve(baseDir, `${name}.ejs`);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  try {
    if (!fs.existsSync(resolved)) return null;
    if (!fs.statSync(resolved).isFile()) return null;
  } catch {
    return null;
  }
  return subdir ? `${subdir}/${name}` : name;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function safeHttpUrl(raw) {
  if (typeof raw !== "string") return "";
  try {
    const u = new URL(raw.trim());
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.href;
    }
  } catch {
    return "";
  }
  return "";
}

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num * 256) + n;
  }
  return num >>> 0;
}

function isPrivateIpv4Int(n) {
  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first === 198 && second === 51 && ((n >>> 8) & 0xff) === 100) return true; // 198.51.100.0/24
  if (first === 203 && second === 0 && ((n >>> 8) & 0xff) === 113) return true; // 203.0.113.0/24
  if (first >= 224) return true; // multicast & reserved (224.0.0.0+)
  return false;
}

function expandIpv6(ip) {
  let clean = ip.split("%")[0].toLowerCase();
  // Convert embedded IPv4 suffix if present (e.g. ::ffff:127.0.0.1)
  const lastColon = clean.lastIndexOf(":");
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes(".")) {
    const v4Int = ipv4ToInt(clean.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    clean = `${clean.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  const nums = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(parseInt(g, 16));
  }
  return nums;
}

function isPrivateOrReservedIp(ip) {
  if (typeof ip !== "string" || !ip) return true;
  const clean = ip.replace(/^\[|\]$/g, "").split("%")[0].trim();
  const kind = net.isIP(clean);
  if (kind === 4) {
    const n = ipv4ToInt(clean);
    return n === null || isPrivateIpv4Int(n);
  }
  if (kind === 6) {
    const g = expandIpv6(clean);
    if (!g) return true;
    const isAllZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    // :: and ::1
    if (isAllZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
      return true;
    }
    // IPv4-mapped ::ffff:a.b.c.d or IPv4-compatible ::a.b.c.d
    if (isAllZeroPrefix && (g[5] === 0xffff || g[5] === 0)) {
      const v4 = ((g[6] << 16) | g[7]) >>> 0;
      return isPrivateIpv4Int(v4);
    }
    // 64:ff9b::/96 NAT64
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      const v4 = ((g[6] << 16) | g[7]) >>> 0;
      return isPrivateIpv4Int(v4);
    }
    // fc00::/7 Unique local
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-local
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 Documentation, 2001::/32 Teredo, 2002::/16 6to4
    if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0x0000)) return true;
    if (g[0] === 0x2002) {
      const v4 = ((g[1] << 16) | g[2]) >>> 0;
      return isPrivateIpv4Int(v4);
    }
    return false;
  }
  return true;
}

function isDisallowedHostname(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host === "metadata" ||
    host === "ip6-localhost" ||
    host === "ip6-loopback"
  ) {
    return true;
  }
  // Reject integer / hex / octal single-label IP representations like 2130706433 or 0x7f000001
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) return true;
  return false;
}

async function validateExternalHttpUrl(rawUrl, options = {}) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("無効なURL形式です");
  }

  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("httpまたはhttpsのURLのみ許可されています");
  }
  if (u.username || u.password) {
    throw new Error("URLに認証情報を含めることはできません");
  }

  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isDisallowedHostname(host)) {
    throw new Error("内部ネットワークまたは予約済みホストへのアクセスは許可されていません");
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("プライベートまたは予約済みIPアドレスへのアクセスは許可されていません");
    }
    return { url: u, addresses: [{ address: host, family: net.isIP(host) }] };
  }

  if (options.resolveDns === false) {
    return { url: u, addresses: [] };
  }

  const lookupFn = options.lookup || dns.promises.lookup;
  let records;
  try {
    records = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new Error("ホスト名の解決に失敗しました");
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("ホスト名の解決結果が空です");
  }

  for (const rec of records) {
    if (!rec || isPrivateOrReservedIp(rec.address)) {
      throw new Error("プライベートまたは予約済みIPアドレスへのアクセスは許可されていません");
    }
  }

  return { url: u, addresses: records };
}

function createSsrfSafeLookup(lookupFn = dns.lookup) {
  return function safeLookup(hostname, opts, cb) {
    let options = opts;
    let callback = cb;
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    const cleanHost = String(hostname || "").replace(/^\[|\]$/g, "");
    if (isDisallowedHostname(cleanHost)) {
      return callback(new Error("Blocked internal hostname"));
    }
    lookupFn(hostname, { ...(options || {}), all: true, verbatim: true }, (err, records) => {
      if (err) return callback(err);
      if (!Array.isArray(records) || records.length === 0) {
        return callback(new Error("DNS lookup returned no addresses"));
      }
      for (const rec of records) {
        if (!rec || isPrivateOrReservedIp(rec.address)) {
          return callback(new Error("Blocked private or reserved IP address"));
        }
      }
      if (options && options.all) {
        return callback(null, records);
      }
      return callback(null, records[0].address, records[0].family);
    });
  };
}

async function safeAxiosGet(rawUrl, options = {}) {
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : 4;
  const timeout = options.timeout || 8000;
  const maxContentLength = options.maxContentLength || 2 * 1024 * 1024;
  const headers = options.headers || {};
  const lookupFn = options.lookup;
  const safeLookup = createSsrfSafeLookup();

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url: validatedUrl } = await validateExternalHttpUrl(currentUrl, {
      resolveDns: true,
      lookup: lookupFn,
    });

    const response = await axios.get(validatedUrl.href, {
      headers,
      timeout,
      maxRedirects: 0,
      maxContentLength,
      maxBodyLength: 1024 * 1024,
      responseType: options.responseType || "text",
      lookup: lookupFn ? undefined : safeLookup,
      validateStatus: (status) => status >= 200 && status < 400,
    });

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers && response.headers.location;
      if (!loc) {
        throw new Error("不正なリダイレクト応答です");
      }
      if (hop === maxRedirects) {
        throw new Error("リダイレクト回数が上限を超えました");
      }
      currentUrl = new URL(loc, validatedUrl).href;
      continue;
    }

    return { response, finalUrl: validatedUrl.href };
  }

  throw new Error("リダイレクト回数が上限を超えました");
}

module.exports = {
  SESSION_COOKIE_NAME,
  verifyPasscode,
  resetClaimedPasscodeForTest,
  createSessionToken,
  verifySessionToken,
  isHttpsRequest,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  isValidVideoId,
  isValidStrictId,
  isValidYouTubeRefId,
  resolveSafeView,
  escapeHtml,
  safeJson,
  safeHttpUrl,
  isPrivateOrReservedIp,
  isDisallowedHostname,
  validateExternalHttpUrl,
  safeAxiosGet,
};
