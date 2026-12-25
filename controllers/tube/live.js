const express = require("express");
const router = express.Router();
const miniget = require("miniget");
const wakamess = require("../../server/wakame.js");
const security = require("../../server/security.js");

const RETRY_DELAY_MS = 1000;
const MINIGET_RETRY_LIMIT = 3;

router.get("/s/:id", async (req, res) => {
  const videoId = req.params.id;
  if (!security.isValidVideoId(videoId)) {
    return res.status(400).send("無効な動画IDです");
  }

  try {
    const videoInfo = await wakamess.ggvideo(videoId);
    const hlsUrl = videoInfo && videoInfo.hlsUrl;
    if (!hlsUrl) {
      return res.status(502).send("No live stream URL available.");
    }

    await security.validateExternalHttpUrl(hlsUrl, { resolveDns: true });

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");

    const fetchStreamWithRetry = (url, retryCount = 0) => {
      try {
        const stream = miniget(url);
        let started = false;
        stream.once("data", () => {
          started = true;
        });
        stream.on("error", (err) => {
          console.error("Error while streaming HLS:", err);
          if (!started && !res.headersSent && retryCount < MINIGET_RETRY_LIMIT) {
            setTimeout(() => fetchStreamWithRetry(url, retryCount + 1), RETRY_DELAY_MS);
          } else if (!res.headersSent) {
            res.status(502).send("Failed to stream after multiple retries.");
          } else {
            res.end();
          }
        });
        stream.pipe(res);
      } catch (err) {
        if (!res.headersSent && retryCount < MINIGET_RETRY_LIMIT) {
          setTimeout(() => fetchStreamWithRetry(url, retryCount + 1), RETRY_DELAY_MS);
        } else if (!res.headersSent) {
          res.status(502).send("Failed to fetch stream after multiple retries.");
        }
      }
    };

    fetchStreamWithRetry(hlsUrl);
  } catch (error) {
    console.error("Error fetching video info:", error);
    if (!res.headersSent) {
      res.status(502).send("ライブ配信の取得に失敗しました。");
    }
  }
});

module.exports = router;
