"use strict";
const express = require("express");
const path = require("path");
const compression = require("compression");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const serverYt = require("./server/youtube.js");
const security = require("./server/security.js");

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.locals.escapeHtml = security.escapeHtml;
app.locals.safeJson = security.safeJson;
app.locals.safeHttpUrl = security.safeHttpUrl;
app.locals.isValidVideoId = security.isValidVideoId;
app.locals.isValidYouTubeRefId = security.isValidYouTubeRefId;

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.use(compression());
app.use(express.static(path.join(__dirname, "public")));
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

// ② ログインなしで開けるページ。
//    public 配下のファイル(css/js/robots.txt など)は上の express.static が先に返すので、ここに来るのは /login 等。
const PUBLIC_PATHS = new Set(["/login", "/login/", "/logout", "/favicon.ico"]);

function isPublicPath(p) {
  const lower = String(p || "").toLowerCase();
  const trimmed = lower.replace(/\/+$/, "") || "/";
  return PUBLIC_PATHS.has(p) || PUBLIC_PATHS.has(lower) || trimmed === "/login" || trimmed === "/logout";
}

// 他のサイトからの呼び出しを拒否する (他サイトのJavaScript、画像・フォーム送信など)。
// 他サイトからの「ページ移動」(リンクで開く・iframeに埋め込む。どちらもGET)だけは許可する。
// CORSは使わないので、他サイトのJavaScriptはこのサイトの中身を読めない。
function isCrossSite(req) {
  const site = req.get("sec-fetch-site");
  if (site) return site === "cross-site";
  const origin = req.get("origin"); // Sec-Fetch-* を送らない古いブラウザ向けの確認
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.get("host");
  } catch (e) {
    return true;
  }
}

app.use((req, res, next) => {
  // ログイン画面のGET/HEADは他サイトからのリンク・iframeでも開けるようにする
  // ただし POST /login や /logout へのクロスサイト送信は拒否する
  if (isPublicPath(req.path) && (req.method === "GET" || req.method === "HEAD")) {
    return next();
  }
  const dest = req.get("sec-fetch-dest");
  const isPage =
    req.get("sec-fetch-mode") === "navigate" &&
    (dest === "document" || dest === "iframe" || dest === "frame") &&
    (req.method === "GET" || req.method === "HEAD");
  if (isCrossSite(req) && !isPage) {
    return res.status(403).json({ error: "forbidden" });
  }
  next();
});

// 「アドレスバーで開いた」「リンクをクリックした」など、画面を表示するためのリクエストかどうか
function isPageNavigation(req) {
  if (req.get("sec-fetch-mode") === "navigate") return true; // ブラウザのページ移動
  const dest = req.get("sec-fetch-dest");
  if (dest === "document" || dest === "iframe" || dest === "frame") return true; // iframe 埋め込み
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (req.get("x-requested-with") === "XMLHttpRequest") return false; // 古い fetch ライブラリ
  // Sec-Fetch-* を送らない環境(古いブラウザ・bot・curl)は Accept で判断する。
  // "*/*" はページ移動とも API とも取れるので、API 扱い(401)にする
  return /\btext\/html\b/i.test(req.get("accept") || "");
}

// ① ログイン確認: 署名付きセッションCookie (wkt_session) をサーバー側で検証する。
app.use((req, res, next) => {
  if (isPublicPath(req.path)) return next();
  const token = req.cookies && req.cookies[security.SESSION_COOKIE_NAME];
  const session = security.verifySessionToken(token);
  if (session) {
    req.session = session;
    return next();
  }

  // リダイレクトや 401 をブラウザ/CDN にキャッシュさせない
  res.set("Cache-Control", "no-store");

  // 画面内の通信(fetch・画像・API)には 401 を返す (リダイレクトすると HTML が返って JSON 解析で壊れるため)
  if (!isPageNavigation(req)) return res.status(401).json({ error: "login required" });

  // ページを見ようとしている場合は /login へ
  return res.redirect(302, "/login");
});

app.get("/", (req, res) => {
  if (req.query.r === "y") {
    res.render("home/index");
  } else {
    res.redirect("/wkt");
  }
});

app.get("/app", (req, res) => {
  res.render("app/list");
});

app.use("/wkt", require("./routes/wakametube"));
app.use("/game", require("./routes/game"));
app.use("/tools", require("./routes/tools"));
app.use("/other", require("./routes/other"));
app.use("/wakams", require("./routes/music"));
app.use("/blog", require("./routes/blog"));

app.get("/login", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.render("home/login");
});

app.post("/login", (req, res) => {
  res.set("Cache-Control", "no-store");
  const mode = req.body && typeof req.body.mode === "string" ? req.body.mode : "passcode";
  const isHttps = security.isHttpsRequest(req);

  if (mode === "guest") {
    const token = security.createSessionToken("guest");
    res.setHeader("Set-Cookie", security.buildSessionCookieHeader(token, isHttps));
    return res.json({ ok: true, role: "guest" });
  }

  const passcode = req.body && typeof req.body.passcode === "string" ? req.body.passcode : "";
  if (!security.verifyPasscode(passcode)) {
    return res.status(401).json({ ok: false, error: "コードが違います。再確認してください。" });
  }

  const token = security.createSessionToken("user");
  res.setHeader("Set-Cookie", security.buildSessionCookieHeader(token, isHttps));
  return res.json({ ok: true, role: "user" });
});

app.post("/logout", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.setHeader("Set-Cookie", security.buildClearSessionCookieHeader(security.isHttpsRequest(req)));
  return res.json({ ok: true });
});

app.get("/watch", (req, res) => {
  const videoId = req.query.v;
  if (security.isValidVideoId(videoId)) {
    res.redirect(`/wkt/watch/${videoId}`);
  } else {
    res.redirect("/wkt/trend");
  }
});

app.get("/channel/:id", (req, res) => {
  const id = req.params.id;
  if (!security.isValidYouTubeRefId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効なチャンネルIDです。",
    });
  }
  return res.redirect(`/wkt/c/${encodeURIComponent(id)}`);
});

app.get("/channel/:id/join", (req, res) => {
  const id = req.params.id;
  if (!security.isValidYouTubeRefId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効なチャンネルIDです。",
    });
  }
  return res.redirect(`/wkt/c/${encodeURIComponent(id)}`);
});

app.get("/hashtag/:des", (req, res) => {
  const des = String(req.params.des || "").slice(0, 100);
  return res.redirect(`/wkt/s?q=${encodeURIComponent(des)}`);
});

app.use("/sandbox", require("./routes/sandbox"));

app.use((req, res) => {
  res.status(404).render("error.ejs", {
    title: "404 Not found",
    content: "そのページは存在しません。",
  });
});

app.use((err, req, res, next) => {
  console.error("Unhandled Express error:", err);
  if (res.headersSent) return next(err);
  if (!isPageNavigation(req)) {
    return res.status(500).json({ error: "内部エラーが発生しました。" });
  }
  return res.status(500).render("error.ejs", {
    title: "500 Error",
    content: "処理中にエラーが発生しました。",
  });
});

app.on("error", console.error);

// 起動と同時にYouTubeクライアントの準備を始めておく(ここでは待たない)。
// アクセスが来たときは server/youtube.js 側が「準備が終わるまで待つ」ので、
// 準備中のアクセスで失敗することはない。
function warmUpYouTube() {
  serverYt.getClient()
    .then(() => console.log("YouTube client initialized successfully"))
    .catch((e) => {
      console.error("YouTube client initialization failed:", e.message, "cause:", e.cause);
      if (require.main === module) {
        // 常駐サーバー(Render/Railwayなど)では、30秒後に準備をやり直す
        console.log("Retrying YouTube client initialization in 30s...");
        setTimeout(warmUpYouTube, 30000);
      }
      // サーバーレス(Vercel/Netlify)では、次のアクセス時に自動でやり直される
    });
}

process.on("unhandledRejection", console.error);
warmUpYouTube();

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 3000;

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on ${PORT}`);
  });
}
