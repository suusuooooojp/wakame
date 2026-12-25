const express = require("express");
const router = express.Router();
const serverYt = require("../../server/youtube.js");
const wakamess = require("../../server/wakame.js");
const security = require("../../server/security.js");
const axios = require("axios");

const user_agent =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36";

// サーバーリスト (表示用等のベース設定)
const serverUrls = ["invidious", "acethinker", "freemake", "siawaseok", "rapidapi", "min-tube2-api"];
const allowedServers = new Set(serverUrls);

// ▼▼▼ メモリキャッシュを確認する専用の順番 ▼▼▼
const memoryCacheCheckOrder = ["siawaseok", "freemake", "rapidapi", "invidious", "acethinker", "min-tube2-api"];

// ▼▼▼ APIごとのキャッシュ生存期間 (秒) ▼▼▼
const apiTtlSettings = {
  invidious: 21540, // 5時間59分
  acethinker: 21540, // 5時間59分
  freemake: 600, // 10分
  siawaseok: 600, // 10分
  rapidapi: 600, // 10分
  "min-tube2-api": 21540, // 5時間59分
};

const MAX_CACHE_ENTRIES = 500;

function getTtlMs(apiName) {
  const seconds = apiTtlSettings[apiName] || 600;
  return seconds * 1000;
}

function getTtlSec(apiName) {
  return apiTtlSettings[apiName] || 600;
}

// ▼▼▼ メモリキャッシュ & 同時リクエスト防止用変数 ▼▼▼
const videoCache = new Map();
const activeRequests = new Map();

function setVideoCache(key, entry) {
  if (videoCache.has(key)) videoCache.delete(key);
  while (videoCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = videoCache.keys().next().value;
    if (oldestKey === undefined) break;
    videoCache.delete(oldestKey);
  }
  videoCache.set(key, entry);
}

// 通常のメモリキャッシュ検索ロジック
function getNormalMemoryCache(videoId, selectedApi) {
  if (selectedApi) {
    const key = `${videoId}_${selectedApi}`;
    const data = videoCache.get(key);
    if (data && Date.now() - data.timestamp < getTtlMs(selectedApi)) {
      return { data, api: selectedApi, key };
    }
  } else {
    for (const api of memoryCacheCheckOrder) {
      const key = `${videoId}_${api}`;
      const data = videoCache.get(key);
      if (data && Date.now() - data.timestamp < getTtlMs(api)) {
        return { data, api, key };
      }
    }
  }
  return null;
}

router.get("/:id", async (req, res) => {
  const videoId = req.params.id;
  if (!security.isValidVideoId(videoId)) {
    return res.status(400).send("videoIDが正しくありません");
  }

  const cookies = req.cookies || {};
  const wakames = cookies.playbackMode;

  if (wakames === "edu") return res.redirect(`/wkt/yt/edu/${videoId}`);
  if (wakames === "nocookie") return res.redirect(`/wkt/yt/nocookie/${videoId}`);

  const rawServer = req.query.server;
  const selectedApi = typeof rawServer === "string" && allowedServers.has(rawServer) ? rawServer : undefined;
  const isTrend = req.query.trend !== undefined;

  let cachedData = null;
  let hitCacheKey = null;
  let hitApiName = null;

  if (!isTrend) {
    const cacheResult = getNormalMemoryCache(videoId, selectedApi);
    if (cacheResult) {
      cachedData = cacheResult.data;
      hitApiName = cacheResult.api;
      hitCacheKey = cacheResult.key;
    }
  }

  if (cachedData) {
    console.log(`🚀 メモリキャッシュヒット (外部通信スキップ): ${hitCacheKey}`);
    const ttlSec = getTtlSec(hitApiName);
    res.setHeader("Cache-Control", `public, s-maxage=${ttlSec}, stale-while-revalidate=30`);

    const finalRenderData = { ...cachedData.renderData };
    if (selectedApi) {
      finalRenderData.fallbackMessage = null;
    } else {
      finalRenderData.fallbackMessage = `キャッシュを確認したため、自動的に「${hitApiName}」を使用しました。`;
    }

    return res.render("tube/watch.ejs", finalRenderData);
  }

  const requestKey = selectedApi ? `${videoId}_${selectedApi}` : `${videoId}_auto`;

  if (activeRequests.has(requestKey)) {
    console.log(`⏳ 同時リクエスト発生: 代表リクエストの取得完了を待機中... (${requestKey})`);
    try {
      const { renderData, usedApi } = await activeRequests.get(requestKey);
      const ttlSec = getTtlSec(usedApi);
      res.setHeader("Cache-Control", `public, s-maxage=${ttlSec}, stale-while-revalidate=30`);

      const finalRenderData = { ...renderData };
      if (selectedApi) {
        finalRenderData.fallbackMessage = null;
      } else {
        finalRenderData.fallbackMessage = `キャッシュを確認したため、自動的に「${usedApi}」を使用しました。`;
      }

      return res.render("tube/watch.ejs", finalRenderData);
    } catch (error) {
      return renderError(res, videoId, selectedApi || "invidious", error);
    }
  }

  const fetchPromise = (async () => {
    let baseUrl = selectedApi || "invidious";
    let apiToUse = selectedApi || "invidious";
    let fallbackMessage = null;
    let cacheSource = selectedApi ? `${selectedApi} (明示指定)` : "Invidious (デフォルト)";

    if (isTrend) {
      const reqOptions = { timeout: 5000, headers: { "User-Agent": user_agent } };
      const [siaRes] = await Promise.allSettled([
        axios.get("https://siatube.com/api/stream/dashboard/status", reqOptions),
      ]);

      const siaItems = siaRes.status === "fulfilled" ? siaRes.value.data?.cache?.items : null;
      const isSiaCached = Array.isArray(siaItems) && siaItems.some((item) => item.videoid === videoId);

      let remoteHitApi = null;
      if (isSiaCached) {
        remoteHitApi = "siawaseok";
      }

      if (remoteHitApi) {
        apiToUse = remoteHitApi;
        baseUrl = remoteHitApi;
        fallbackMessage = `キャッシュを確認したため、自動的に「${apiToUse}」を使用しました。`;
        cacheSource = `リモートキャッシュ (${apiToUse})`;
        console.log(`🎯 リモートキャッシュヒット: ${apiToUse} (${videoId})`);

        const localCacheKey = `${videoId}_${apiToUse}`;
        const localCachedData = videoCache.get(localCacheKey);

        if (localCachedData && Date.now() - localCachedData.timestamp < getTtlMs(apiToUse)) {
          console.log(`🎯 リモートキャッシュヒット後、メモリキャッシュを発見 (${apiToUse}) - ${videoId}`);
          const finalRenderData = { ...localCachedData.renderData };
          if (selectedApi && selectedApi === apiToUse) {
            finalRenderData.fallbackMessage = null;
          } else {
            finalRenderData.fallbackMessage = fallbackMessage;
          }
          return { renderData: finalRenderData, usedApi: apiToUse };
        }
      } else {
        console.log(`ℹ️ リモートキャッシュなし (${videoId})`);
        const normalCache = getNormalMemoryCache(videoId, selectedApi);

        if (normalCache) {
          console.log(`🎯 リモートキャッシュなし後、通常のメモリキャッシュを発見 (${normalCache.api}) - ${videoId}`);
          const finalRenderData = { ...normalCache.data.renderData };
          if (selectedApi) {
            finalRenderData.fallbackMessage = null;
          } else {
            finalRenderData.fallbackMessage = `キャッシュを確認したため、自動的に「${normalCache.api}」を使用しました。`;
          }
          return { renderData: finalRenderData, usedApi: normalCache.api };
        }

        apiToUse = selectedApi || "invidious";
        baseUrl = selectedApi || "invidious";
        cacheSource = selectedApi ? `${selectedApi} (明示指定・リモートキャッシュなし)` : "Invidious (リモートキャッシュなし)";
      }
    } else {
      apiToUse = selectedApi || "invidious";
      baseUrl = selectedApi || "invidious";
      cacheSource = selectedApi ? `${selectedApi} (明示指定・リモートキャッシュスキップ)` : "Invidious (通常時・リモートキャッシュスキップ)";
      console.log(`ℹ️ リモートキャッシュスキップ: ${apiToUse} を使用 (${videoId})`);
    }

    const videoData = await wakamess.getYouTube(videoId, apiToUse);
    const Info = await serverYt.infoGet(videoId);

    const watch_next_feed = serverYt.normalizeWatchNextFeed(Info.watch_next_feed);
    const channels = serverYt.extractChannels(Info);
    const videoInfo = {
      title: Info.primary_info?.title?.text || "",
      channels,
      channelId: channels[0].id,
      channelIcon: channels[0].icon,
      channelName: channels[0].name,
      channelSubsc: channels[0].subsc,
      published: Info.primary_info?.published,
      viewCount: Info.primary_info?.view_count?.view_count?.text || "",
      likeCount:
        Info.primary_info?.menu?.top_level_buttons?.short_like_count ||
        Info.primary_info?.menu?.top_level_buttons?.like_count ||
        Info.basic_info?.like_count ||
        "",
      description: Info.secondary_info?.description?.text || "",
      watch_next_feed,
    };

    const renderData = { videoData, videoInfo, videoId, baseUrl, fallbackMessage };

    const saveCacheKey = `${videoId}_${apiToUse}`;
    const cacheTtlMs = getTtlMs(apiToUse);

    setVideoCache(saveCacheKey, {
      timestamp: Date.now(),
      renderData,
    });
    console.log(`💾 メモリキャッシュに新規保存しました [ソース: ${cacheSource}] -> キー: ${saveCacheKey} (TTL: ${cacheTtlMs / 1000}秒)`);

    const timer = setTimeout(() => {
      const currentCache = videoCache.get(saveCacheKey);
      if (currentCache && Date.now() - currentCache.timestamp >= cacheTtlMs) {
        videoCache.delete(saveCacheKey);
        console.log(`🗑️ メモリキャッシュの期限が切れたため解放しました: ${saveCacheKey}`);
      }
    }, cacheTtlMs);
    if (typeof timer.unref === "function") timer.unref();

    return { renderData, usedApi: apiToUse };
  })();

  activeRequests.set(requestKey, fetchPromise);

  try {
    const { renderData, usedApi } = await fetchPromise;
    const ttlSec = getTtlSec(usedApi);
    res.setHeader("Cache-Control", `public, s-maxage=${ttlSec}, stale-while-revalidate=30`);
    res.render("tube/watch.ejs", renderData);
  } catch (error) {
    return renderError(res, videoId, selectedApi || "invidious", error);
  } finally {
    activeRequests.delete(requestKey);
  }
});

function renderError(res, videoId, baseUrl, error) {
  res.status(500).render("tube/mattev.ejs", {
    videoId,
    baseUrl,
    serverUrls,
    error: "動画を取得できませんでした。サーバーを変更して再試行してください。",
    details: error && error.message ? String(error.message).slice(0, 200) : "取得エラー",
  });
}

module.exports = router;
