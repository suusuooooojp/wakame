const express = require("express");
const router = express.Router();
const https = require("https");
const undici = require("undici");
const miniget = require("miniget");
const serverYt = require("../../server/youtube.js");
const wakamess = require("../../server/wakame.js");
const security = require("../../server/security.js");

const redirectDispatcher = new undici.Agent().compose(
  undici.interceptors.redirect({ maxRedirections: 4 })
);

router.use(express.urlencoded({ extended: true }));
router.use(express.json());

const user_agent =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36";

function isNetlifyReq(req) {
  return process.env.NETLIFY === "true" || !!req.headers["x-nf-request-id"];
}

function redirectNetlifyImage(res, url) {
  return res.redirect(302, `/.netlify/images?url=${encodeURIComponent(url)}`);
}

const THUMB_HOSTS = new Map([
  ["i.ytimg.com", (id, q) => `https://i.ytimg.com/vi/${id}/${q}`],
  ["s.ytimg.com", (id, q) => `https://s.ytimg.com/vi/${id}/${q}`],
  ["img.youtube.com", (id, q) => `https://img.youtube.com/vi/${id}/${q}`],
  ["ytimg.googleusercontent.com", (id, q) => `https://ytimg.googleusercontent.com/vi/${id}/${q}`],
  ["wsrv.nl", (id, q) => `https://wsrv.nl/?url=https://i.ytimg.com/vi/${id}/${q}`],
]);

function sanitizeProxyPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) return null;
  if (rawPath.includes("..") || rawPath.includes("\\") || rawPath.includes("@") || rawPath.startsWith("//")) {
    return null;
  }
  return rawPath;
}

router.get("/suggest", (req, res) => {
  const keyword = req.query.keyword;
  if (typeof keyword !== "string" || !keyword.trim() || keyword.length > 200) {
    return res.json([]);
  }
  const options = {
    hostname: "www.google.com",
    path: `/complete/search?client=youtube&hl=ja&ds=yt&q=${encodeURIComponent(keyword.trim())}`,
    method: "GET",
    headers: {
      "User-Agent": "Mozilla/5.0",
    },
    timeout: 5000,
  };
  const request = https.request(options, (response) => {
    let data = "";
    response.on("data", (chunk) => {
      if (data.length < 512 * 1024) data += chunk;
    });
    response.on("end", () => {
      if (res.headersSent) return;
      const start = data.indexOf("[");
      const end = data.lastIndexOf("]");
      if (start < 0 || end < start) {
        return res.status(502).json({ error: "サジェストの取得に失敗しました" });
      }
      const jsonString = data.substring(start, end + 1);
      try {
        const suggestionsArray = JSON.parse(jsonString);
        const suggestions = Array.isArray(suggestionsArray[1])
          ? suggestionsArray[1].map((i) => i[0]).filter((v) => typeof v === "string")
          : [];
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.json(suggestions);
      } catch (error) {
        console.error("JSON parse error:", error);
        return res.status(502).json({ error: "えらー。あらら" });
      }
    });
  });
  request.on("timeout", () => {
    request.destroy();
    if (!res.headersSent) res.status(504).json({ error: "タイムアウトしました" });
  });
  request.on("error", (error) => {
    console.error("Request error:", error);
    if (!res.headersSent) res.status(502).json({ error: "えらー。あらら" });
  });
  request.end();
});

router.get("/vi*", async (req, res) => {
  const isNetlify = isNetlifyReq(req);
  const range = req.headers.range;
  const urlPath = sanitizeProxyPath(req.url.split("?")[0]);
  if (!urlPath) {
    return res.status(400).send("Invalid thumbnail path");
  }
  const parts = urlPath.split("/");

  let videoId = "";
  let requestedQuality = "";

  if (parts.length >= 4 && parts[1] === "vi") {
    videoId = parts[2];
    requestedQuality = parts[3];
  }

  if (!security.isValidVideoId(videoId) || !/^[a-z0-9_]+\.(jpg|webp)$/i.test(requestedQuality)) {
    return res.status(400).send("Invalid thumbnail parameters");
  }

  const fallbackList = ["maxresdefault.jpg", "sddefault.jpg", "hqdefault.jpg", "mqdefault.jpg", "default.jpg"];
  const qualitiesToTry = [requestedQuality];
  fallbackList.forEach((q) => {
    if (!qualitiesToTry.includes(q)) qualitiesToTry.push(q);
  });

  const toThumbUrl = THUMB_HOSTS.get(req.cookies && req.cookies.wkt_ytimg);
  const redirectable = !!toThumbUrl;
  const redirectThumb = (quality) => {
    res.set("Cache-Control", "private, max-age=3600");
    return res.redirect(302, toThumbUrl(videoId, quality));
  };

  let headersForwarded = false;
  let success = false;

  for (const quality of qualitiesToTry) {
    const targetUrl = `https://i.ytimg.com/vi/${videoId}/${quality}`;

    try {
      const request = await undici.request(targetUrl, {
        method: redirectable ? "HEAD" : "GET",
        headers: {
          "User-Agent": user_agent,
          ...(range && { range }),
        },
        dispatcher: redirectDispatcher,
      });

      if (request.statusCode === 200 || request.statusCode === 206) {
        if (redirectable) {
          await request.body.dump();
          return redirectThumb(quality);
        }

        if (isNetlify) {
          await request.body.dump();
          return redirectNetlifyImage(res, targetUrl);
        }

        res.status(request.statusCode);
        if (!headersForwarded) {
          for (const h of ["Accept-Ranges", "Content-Type", "Content-Range", "Content-Length", "Cache-Control"]) {
            const headerValue = request.headers[h.toLowerCase()];
            if (headerValue) res.setHeader(h, headerValue);
          }
          headersForwarded = true;
        }
        request.body.pipe(res);
        request.body.on("error", (err) => {
          console.error(err);
          if (!res.headersSent) res.status(502).send("画像の取得に失敗しました");
        });
        success = true;
        break;
      } else {
        await request.body.dump();
      }
    } catch (err) {
      console.error(`Fetch failed for ${targetUrl}:`, err.message);
    }
  }

  if (!success) {
    if (redirectable) return redirectThumb(requestedQuality);

    const fallbackUrl = `https://i.ytimg.com/vi/${videoId}/${requestedQuality}`;
    if (isNetlify) {
      return redirectNetlifyImage(res, fallbackUrl);
    }

    try {
      const stream = miniget(fallbackUrl, {
        headers: { "User-Agent": user_agent },
      });
      stream.on("error", (err) => {
        console.error("minigetエラー:", err);
        if (!res.headersSent) res.status(502).send("画像の取得に失敗しました");
      });
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) res.status(502).send("画像の取得に失敗しました");
    }
  }
});

router.get("/s_p/*", async (req, res) => {
  const range = req.headers.range;
  let reqUrl;
  try {
    reqUrl = new URL(req.url, "https://i.ytimg.com");
  } catch {
    return res.status(400).send("Invalid path");
  }

  const safePath = sanitizeProxyPath(reqUrl.pathname);
  if (!safePath || !/^\/s_p\/[a-zA-Z0-9_./%-]+$/.test(safePath)) {
    return res.status(400).send("Invalid path");
  }

  const hostParam = reqUrl.searchParams.get("__h") || "";
  const host = /^i\d*\.ytimg\.com$/.test(hostParam) ? hostParam : "i.ytimg.com";
  reqUrl.searchParams.delete("__h");

  const targetUrl = new URL(`https://${host}${safePath}${reqUrl.search}`);
  if (targetUrl.hostname !== host) {
    return res.status(400).send("Invalid target host");
  }

  try {
    const request = await undici.request(targetUrl.href, {
      headers: {
        "User-Agent": user_agent,
        ...(range && { range }),
      },
      dispatcher: redirectDispatcher,
    });

    res.status(request.statusCode);
    for (const h of ["Accept-Ranges", "Content-Type", "Content-Range", "Content-Length", "Cache-Control"]) {
      const headerValue = request.headers[h.toLowerCase()];
      if (headerValue) res.setHeader(h, headerValue);
    }
    request.body.pipe(res);
    request.body.on("error", (err) => {
      console.error(err);
      if (!res.headersSent) res.status(502).send("画像の取得に失敗しました");
    });
  } catch (err) {
    console.error(`Fetch failed for ${targetUrl.href}:`, err.message);
    if (!res.headersSent) res.status(502).json({ error: "えらー。あらら" });
  }
});

router.get(["/yt3/*", "/ytc/*"], async (req, res) => {
  const isNetlify = isNetlifyReq(req);
  const rawSubPath = req.url.startsWith("/yt3/") ? req.url.slice(4) : req.url;
  const pathOnly = sanitizeProxyPath(rawSubPath.split("?")[0]);
  if (!pathOnly) {
    return res.status(400).send("Invalid image path");
  }

  let targetUrl;
  try {
    targetUrl = new URL(rawSubPath, "https://yt3.ggpht.com");
  } catch {
    return res.status(400).send("Invalid image URL");
  }
  if (targetUrl.origin !== "https://yt3.ggpht.com") {
    return res.status(400).send("Invalid image host");
  }

  if (isNetlify) {
    return redirectNetlifyImage(res, targetUrl.href);
  }

  const range = req.headers.range;
  try {
    const request = await undici.request(targetUrl.href, {
      headers: {
        "User-Agent": user_agent,
        ...(range && { range }),
      },
      dispatcher: redirectDispatcher,
    });
    res.status(request.statusCode);
    for (const h of ["Accept-Ranges", "Content-Type", "Content-Range", "Content-Length", "Cache-Control"]) {
      const headerValue = request.headers[h.toLowerCase()];
      if (headerValue) res.setHeader(h, headerValue);
    }
    request.body.on("error", (err) => {
      console.error("yt3 proxy stream error:", err.message);
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    request.body.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).end();
    } else {
      res.destroy();
    }
  }
});

router.get("/comment/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidVideoId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効な動画IDです。",
    });
  }
  try {
    const cm = await serverYt.getComments(id);
    return res.render("tube/back/comment", { cm });
  } catch (error) {
    return res.status(500).render("error.ejs", {
      title: "コメント取得エラー",
      content: "コメントを取得できませんでした。",
    });
  }
});

router.get("/next/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidVideoId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効な動画IDです。",
    });
  }
  try {
    const info = await serverYt.infoGet(id);
    const videoInfo = { watch_next_feed: serverYt.normalizeWatchNextFeed(info.watch_next_feed) };
    return res.render("tube/back/next", { videoInfo });
  } catch (error) {
    return res.status(500).render("error.ejs", {
      title: "関連動画エラー",
      content: "関連動画を取得できませんでした。",
    });
  }
});

router.get("/info/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidVideoId(id)) {
    return res.status(400).json({ error: "無効な動画IDです" });
  }
  try {
    return res.json(await serverYt.infoGet(id));
  } catch (error) {
    console.error(error);
    return res.status(500).render("error.ejs", {
      title: "youtube.js Error",
      content: "動画情報の取得に失敗しました。",
    });
  }
});

router.get("/nextvideo/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidVideoId(id)) {
    return res.status(400).json({ error: "無効な動画IDです" });
  }
  try {
    const info = await serverYt.infoGet(id);
    if (info && info.watch_next_feed) {
      return res.json(info.watch_next_feed);
    }
    throw new Error("Failed to get nextvideo");
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      return res.status(500).render("error.ejs", {
        title: "youtube.js Error",
        content: "関連動画の取得に失敗しました。",
      });
    }
  }
});

router.get("/stream/api/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidVideoId(id)) {
    return res.status(400).json({ error: "無効な動画IDです" });
  }
  try {
    const videoData = await wakamess.getYouTube(id);
    return res.json(videoData);
  } catch (error) {
    return res.status(502).json({ error: "ストリーム情報の取得に失敗しました。" });
  }
});

router.get("/search", async (req, res) => {
  const rawQuery = req.query.q;
  if (typeof rawQuery !== "string" || !rawQuery.trim() || rawQuery.length > 200) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "検索キーワードを入力してください。",
    });
  }
  const query = rawQuery.trim();
  const page = Math.min(Math.max(1, Math.floor(Number(req.query.p)) || 1), 10);
  try {
    return res.render("tube/back/search.ejs", {
      res: await serverYt.search(query, page),
      query,
      page,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).render("error.ejs", {
      title: "検索エラー",
      content: "検索結果の取得に失敗しました。",
    });
  }
});

router.get("/wakame/refresh", async (req, res) => {
  try {
    await wakamess.getapis();
    return res.json("ok");
  } catch (error) {
    console.error(error);
    return res.status(500).render("error.ejs", {
      title: "Error",
      content: "APIリストの更新に失敗しました。",
    });
  }
});

module.exports = router;
