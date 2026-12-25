const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const ytsr = require("ytsr");
const serverYt = require("../server/youtube.js");
const security = require("../server/security.js");

const limit = process.env.LIMIT || 50;
const ALLOWED_TABS = new Set(["videos", "shorts", "live", "releases", "playlists"]);
const ALLOWED_SORTS = new Set(["newest", "popular", "oldest"]);

// 検索ページは10ページまで(server/youtube.js の MAX_SEARCH_PAGES と同じ値)
const pageOf = (q) => Math.min(Math.max(1, Math.floor(Number(q.p)) || 1), 10);

router.use("/watch", require("../controllers/tube/getvideo"));
router.use("/w", require("../controllers/tube/getvideo"));
router.use("/live", require("../controllers/tube/live"));
router.use("/yt", require("../controllers/tube/youtube"));

const REMOTE_VERSION_URL =
  "https://raw.githubusercontent.com/toka-kun/wkt-Plus/refs/heads/master/version.json";

function getLocalVersion() {
  try {
    const versionPath = path.join(__dirname, "../version.json");
    const versionData = JSON.parse(fs.readFileSync(versionPath, "utf8"));
    return versionData.version || "unknown";
  } catch (err) {
    console.error("version.json の読み込みに失敗:", err);
    return "unknown";
  }
}

async function getRemoteVersion() {
  const res = await fetch(REMOTE_VERSION_URL, {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch remote version: HTTP ${res.status}`);
  }

  const versionData = await res.json();
  return versionData.version || "unknown";
}

router.get("/", async (req, res) => {
  const version = getLocalVersion();

  try {
    const latestVersion = await getRemoteVersion();
    const isOutdated =
      version !== "unknown" &&
      latestVersion !== "unknown" &&
      version !== latestVersion;

    res.render("tube/home", {
      version,
      isOutdated,
    });
  } catch (err) {
    console.error("最新 version.json の取得に失敗:", err);
    res.render("tube/home", {
      version,
      isOutdated: false,
    });
  }
});

// ejs を文字列にして返す(描画で失敗したときも、呼び出し側で拾ってフォールバックできるようにする)
function renderToString(res, view, data) {
  return new Promise((resolve, reject) => {
    res.render(view, data, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

// 失敗したとき、同じ検索語・ページ番号のまま別URL(/ss)へ飛ばす
function fallbackTo(req, res, targetPath) {
  const i = req.url.indexOf("?");
  res.redirect(req.baseUrl + targetPath + (i < 0 ? "" : req.url.slice(i)));
}

// 検索ページ(2ページ目以降もviews/tube/search.ejs のみ)
// 失敗したら /wkt/ss にフォールバックする
router.get("/s", async (req, res) => {
  const rawQuery = req.query.q;
  if (typeof rawQuery !== "string" || !rawQuery.trim() || rawQuery.length > 200) {
    return res.redirect(req.baseUrl || "/wkt");
  }
  const query = rawQuery.trim();
  const page = pageOf(req.query);
  try {
    const searchResult = await serverYt.search(query, page);
    if (searchResult?.results?.length > 0) {
      const html = await renderToString(res, "tube/search.ejs", { res: searchResult, query, page });
      return res.send(html);
    }
  } catch {}
  return fallbackTo(req, res, "/ss");
});

// ytsr の検索ページ(views/tube/opu/search.ejs)
router.get("/ss", async (req, res) => {
  const rawQuery = req.query.q;
  if (typeof rawQuery !== "string" || !rawQuery.trim() || rawQuery.length > 200) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "検索キーワードを入力してください。",
    });
  }
  const query = rawQuery.trim();
  const page = pageOf(req.query);
  try {
    const result = await ytsr(query, { limit, pages: page, gl: "JP", hl: "ja" });
    return res.render("tube/opu/search.ejs", { res: result, query, page });
  } catch (error) {
    console.error("ytsr search error:", error);
    return res.status(500).render("error.ejs", {
      title: "検索エラー",
      content: "検索結果の取得に失敗しました。",
    });
  }
});

// 再生リストページ(views/tube/playlist.ejs のみ)
router.get("/p/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidYouTubeRefId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効な再生リストIDです。",
    });
  }
  try {
    const data = await serverYt.getPlaylist(id);
    if (data?.items?.length > 0) {
      const html = await renderToString(res, "tube/playlist.ejs", { ...data, playlistId: id });
      return res.send(html);
    }
  } catch {}
  return res.status(500).render("error.ejs", {
    title: "エラー",
    content: "再生リストの取得に失敗しました。",
  });
});

// /wkt/pp/:id は /wkt/p/:id へ
router.get("/pp/:id", (req, res) => {
  if (!security.isValidYouTubeRefId(req.params.id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効な再生リストIDです。",
    });
  }
  return res.redirect(req.baseUrl + "/p/" + encodeURIComponent(req.params.id));
});

router.get("/c/:id/tab/:tabName", async (req, res) => {
  const { id, tabName } = req.params;
  if (!security.isValidYouTubeRefId(id) || !ALLOWED_TABS.has(tabName)) {
    return res.status(400).json({ items: [], error: "invalid request" });
  }
  const sort = ALLOWED_SORTS.has(req.query.sort) ? req.query.sort : "newest";
  try {
    const data = await serverYt.getChannelTab(id, tabName, sort);
    return res.json(data);
  } catch (err) {
    console.error("Tab fetch failed:", tabName, err);
    return res.status(500).json({ items: [], error: "取得に失敗しました" });
  }
});

router.get("/c/:id", async (req, res) => {
  const id = req.params.id;
  if (!security.isValidYouTubeRefId(id)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "無効なチャンネルIDです。",
    });
  }
  try {
    const data = await serverYt.getChannel(id);
    if (!data) {
      return res.status(404).render("error.ejs", {
        title: "チャンネルが見つかりません",
        content: "チャンネル情報を取得できませんでした。",
      });
    }
    return res.render("tube/channel.ejs", { ...data, channelId: id });
  } catch (err) {
    console.error("Failed to fetch channel", id, err);
    return res.status(500).render("error.ejs", {
      title: "チャンネル取得エラー",
      content: "チャンネル情報の取得に失敗しました。",
    });
  }
});

router.use("/back", require("../controllers/tube/back"));
router.use("/redirect", require("../controllers/tube/redirect"));
router.use("/trend", require("../controllers/tube/trend"));
router.use("/cl", require("../controllers/tube/cl"));

module.exports = router;
