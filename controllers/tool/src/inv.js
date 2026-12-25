const express = require("express");
const router = express.Router();
const security = require("../../../server/security.js");

const MAX_API_WAIT_TIME = 5000;
const MAX_CHECK_URLS = 50;
const videoId = "beFiVQcwVY8";

router.use(express.urlencoded({ extended: true }));
router.use(express.json());

async function fetchStreamUrls(targetVideoId, invidiousapis) {
  const promises = invidiousapis.map(async (instance) => {
    try {
      const { url: validatedBase } = await security.validateExternalHttpUrl(instance, { resolveDns: true });
      const apiEndpoint = `${validatedBase.origin}/api/v1/videos/${targetVideoId}`;
      const { response } = await security.safeAxiosGet(apiEndpoint, {
        timeout: MAX_API_WAIT_TIME,
        maxRedirects: 2,
        responseType: "json",
      });
      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      if (data) {
        if (Array.isArray(data.formatStreams) && data.formatStreams.length > 0) {
          const rawUrl = [...data.formatStreams].reverse().map((s) => s && s.url).find(Boolean);
          const streamUrl = security.safeHttpUrl(rawUrl || "");
          if (!streamUrl) {
            return { success: false, api: validatedBase.origin, reason: "有効なストリームURLが返されませんでした" };
          }
          return { success: true, api: validatedBase.origin, streamUrl };
        } else if (Array.isArray(data.adaptiveFormats) && data.adaptiveFormats.length > 0) {
          const rawUrl = [...data.adaptiveFormats].reverse().map((s) => s && s.url).find(Boolean);
          const streamUrl = security.safeHttpUrl(rawUrl || "");
          if (!streamUrl) {
            return { success: false, api: validatedBase.origin, reason: "有効なストリームURLが返されませんでした" };
          }
          return { success: true, api: validatedBase.origin, streamUrl };
        } else {
          return { success: false, api: validatedBase.origin, reason: "formatStreams も adaptiveFormats も存在しません" };
        }
      }
      return { success: false, api: validatedBase.origin, reason: "レスポンスデータが空です" };
    } catch (error) {
      return {
        success: false,
        api: instance,
        reason: String(error.message || "取得に失敗しました").slice(0, 160),
      };
    }
  });

  const results = await Promise.all(promises);
  const successUrls = [];
  const errorUrls = [];

  for (const result of results) {
    if (result.success) {
      successUrls.push({ api: result.api, streamUrl: result.streamUrl });
    } else {
      errorUrls.push({ api: result.api, reason: result.reason });
    }
  }

  return { successUrls, errorUrls };
}

router.post("/check", async (req, res) => {
  const urls = req.body && req.body.urls;
  if (!urls || !Array.isArray(urls)) {
    return res.status(400).json({ error: "APIのURLを入力してください。" });
  }

  const rawApis = urls
    .filter((u) => typeof u === "string")
    .map((url) => url.match(/https?:\/\/[^\s"',\]]+/g))
    .filter(Boolean)
    .flat();

  const invidiousapis = [...new Set(rawApis.map((url) => url.replace(/\/$/, "")))].slice(0, MAX_CHECK_URLS);

  if (invidiousapis.length === 0) {
    return res.status(400).json({ error: "APIのURLを入力してください。" });
  }

  try {
    const { successUrls, errorUrls } = await fetchStreamUrls(videoId, invidiousapis);
    return res.json({ successUrls, errorUrls });
  } catch (error) {
    return res.status(500).json({ error: "チェック中にエラーが発生しました。" });
  }
});

module.exports = router;
