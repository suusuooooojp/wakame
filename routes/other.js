const express = require("express");
const router = express.Router();
const path = require("path");
const security = require("../server/security.js");

const VIEWS_ROOT = path.join(__dirname, "../views");

// 対応させたいパスのリスト
const targets = ["sia", "xerox", "wista", "nkys", "uow", "labo5", "player", "min", "yuto"];

// キャッシュ用の変数と24時間の有効期限設定 (コンテナ生存期間用)
let tvCache = { data: null, timestamp: 0 };
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24時間 (ミリ秒)
const GITHUB_RAW_URL = "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/apis/hlsUrls.json";

router.get("/", (req, res) => {
  res.render("other/home");
});

// X
router.use("/x", require("../controllers/other/x"));

// Twitch (ライブ/カテゴリー/チャンネル/VOD/クリップ)
router.use("/ttv", require("../controllers/other/twitch"));

// TV専用ルーティング（キャッシュとデータフェッチ）
router.get("/tv", async (req, res) => {
  const now = Date.now();

  // キャッシュがない、または24時間経過している場合にフェッチ
  if (!tvCache.data || now - tvCache.timestamp > CACHE_TTL) {
    try {
      const response = await fetch(GITHUB_RAW_URL, { signal: AbortSignal.timeout(8000) });
      const jsonData = await response.json();

      // hlsUrls.json はフィルタリングせず、そのままキャッシュする
      tvCache = { data: jsonData, timestamp: now };
    } catch (error) {
      console.error("HLS Data fetch error:", error);
      // フェッチ失敗時は既存のキャッシュを使用するか、空のデータを渡す
      if (!tvCache.data) tvCache.data = {};
    }
  }

  // Vercel / Netlify の CDNエッジでキャッシュするためのヘッダーを設定
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=86400, stale-while-revalidate=86400");

  // safeJsonでscriptコンテキストに安全に埋め込む
  res.render("other/tv/home", { tvData: security.safeJson(tvCache.data) });
});

// リスト内の各項目に対して自動的にルーティングを設定
targets.forEach((target) => {
  router.get(`/${target}`, (req, res) => {
    res.render(`other/${target}/home`);
  });

  router.get(`/${target}/:id`, (req, res) => {
    const safeView = security.resolveSafeView(VIEWS_ROOT, `other/${target}`, req.params.id);
    if (!safeView) {
      return res.status(404).render("error.ejs", {
        title: "404 Not found",
        content: "そのページは存在しません。",
      });
    }
    return res.render(safeView);
  });
});

module.exports = router;
