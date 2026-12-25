const express = require("express");
const router = express.Router();
const path = require("path");
const security = require("../server/security.js");

const VIEWS_ROOT = path.join(__dirname, "../views");

// 通常のNode.jsサーバー用のインメモリキャッシュ変数
let cachedStatsData = null;
let statsCacheTimestamp = 0;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1時間（ミリ秒）

router.get("/", (req, res) => {
  res.json({ status: "ok" });
});

// Stats用のルートを /b/:id より前に定義する
router.get("/b/stats", async (req, res) => {
  try {
    res.set("Cache-Control", "public, max-age=3600, s-maxage=3600");

    const now = Date.now();

    if (cachedStatsData && now - statsCacheTimestamp < CACHE_TTL_MS) {
      console.log("Serving stats from memory cache");
      return res.render("blog/stats", { monitorData: cachedStatsData });
    }

    console.log("Fetching new stats from UptimeRobot API");
    const response = await fetch("https://stats.uptimerobot.com/api/getMonitorList/h5He3VeuIe", {
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();

    if (data && data.status === "ok") {
      cachedStatsData = data;
      statsCacheTimestamp = now;
    }

    res.render("blog/stats", { monitorData: data });
  } catch (error) {
    console.error("Failed to fetch UptimeRobot stats:", error);
    res.set("Cache-Control", "no-store");
    res.render("blog/stats", { monitorData: null });
  }
});

// 汎用的なブログページのレンダリング
router.get("/b/:id", (req, res) => {
  const safeView = security.resolveSafeView(VIEWS_ROOT, "blog", req.params.id);
  if (!safeView) {
    return res.status(404).render("error.ejs", {
      title: "404 Not found",
      content: "そのページは存在しません。",
    });
  }
  return res.render(safeView);
});

router.use("/n", require("../controllers/blog/getblog"));

module.exports = router;
