const axios = require("axios");
const express = require("express");
const router = express.Router();
const serverYt = require("../../server/youtube.js");
const security = require("../../server/security.js");

const fetchConfigs = [
  { id: "edurl",        name: "Default",          isDefault: true },
  { id: "edurl_wakame", name: "wakame",           url: "https://raw.githubusercontent.com/wakame02/wktopu/refs/heads/main/edu.text", type: "text" },
  { id: "edurl_sia",    name: "siawaseok",        url: "https://raw.githubusercontent.com/siawaseok3/wakame/master/video_config.json", type: "json", key: "params" },
  { id: "edurl_toka1",  name: "Toka_Kun_-1",      url: "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/keys/key1.json", type: "json", key: "result" },
  { id: "edurl_toka2",  name: "Toka_Kun_-2",      url: "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/keys/key2.json", type: "json", key: "result" },
  { id: "edurl_toka3",  name: "Toka_Kun_-3",      url: "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/keys/key3.json", type: "json", key: "result" },
  { id: "edurl_toka4",  name: "Toka_Kun_-4",      url: "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/keys/key4.json", type: "json", key: "result" },
  { id: "edurl_wool1",  name: "woolisbest4520-1", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/1.txt", type: "text" },
  { id: "edurl_wool2",  name: "woolisbest4520-2", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/2.txt", type: "text" },
  { id: "edurl_wool3",  name: "woolisbest4520-3", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/3.txt", type: "text" },
  { id: "edurl_wool4",  name: "woolisbest4520-4", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/4.txt", type: "text" },
  { id: "edurl_wool5",  name: "woolisbest4520-5", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/5.txt", type: "text" },
  { id: "edurl_wool6",  name: "woolisbest4520-6", url: "https://raw.githubusercontent.com/wista-api-project/auto/refs/heads/main/edu/6.txt", type: "text" },
];

const DEFAULT_KEY_URL = "https://raw.githubusercontent.com/toka-kun/Education/refs/heads/main/keys/defaultKey.json";
const FALLBACK_DEFAULT_ID = "edurl_toka1";

const CACHE_TTL = 60 * 60 * 1000;
const FAIL_TTL = 60 * 1000;
const cache = new Map();
const pending = new Map();

function sanitizeEduParams(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || /[\s"'<>\\]/.test(trimmed)) return "";
  if (!/^[?&][a-zA-Z0-9_=&.%+-]+$/.test(trimmed)) return "";
  return trimmed;
}

function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value);
  if (pending.has(key)) return pending.get(key);

  const promise = (async () => {
    try {
      const value = await loader();
      cache.set(key, { value, expires: Date.now() + CACHE_TTL });
      return value;
    } catch (error) {
      console.error(`Error fetching ${key}: ${error.message}`);
      const fallback = hit ? hit.value : null;
      cache.set(key, { value: fallback, expires: Date.now() + FAIL_TTL });
      return fallback;
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, promise);
  return promise;
}

function findConfig(id) {
  return fetchConfigs.find((c) => c.id === id);
}

async function getDefaultConfig() {
  const targetId = await cached("defaultKey", async () => {
    const response = await axios.get(DEFAULT_KEY_URL, { timeout: 5000 });
    const value = response.data && response.data.id;
    if (typeof value !== "string" || !value) throw new Error("defaultKey.json に id がありません");
    return value;
  });
  const target = fetchConfigs.find((c) => !c.isDefault && (c.id === targetId || c.name === targetId));
  return target || findConfig(FALLBACK_DEFAULT_ID);
}

async function getParamData(config) {
  if (config.isDefault) {
    return getParamData(await getDefaultConfig());
  }
  const data = await cached(config.id, async () => {
    const response = await axios.get(config.url, { timeout: 5000 });
    const value = config.type === "json" ? response.data[config.key] : response.data;
    const clean = sanitizeEduParams(String(value || ""));
    if (!clean) throw new Error("値が空または無効です");
    return clean;
  });
  return data || "";
}

async function getAllParams() {
  const values = {};
  await Promise.all(
    fetchConfigs
      .filter((c) => !c.isDefault)
      .map(async (c) => {
        values[c.id] = await getParamData(c);
      })
  );
  const defaultConfig = await getDefaultConfig();
  for (const c of fetchConfigs.filter((c) => c.isDefault)) {
    values[c.id] = values[defaultConfig.id] || "";
  }
  return { values, defaultConfig };
}

function pickParamConfig(req) {
  const wanted = req.query.param || (req.cookies && req.cookies.eduParam);
  return findConfig(wanted) || findConfig("edurl");
}

fetchConfigs.forEach((config) => {
  router.get(`/${config.id}`, async (req, res) => {
    const data = await getParamData(config);
    res.type("text/plain; charset=utf-8").send(`${data}`);
  });
});

router.get("/edu/:id", async (req, res) => {
  const videoId = req.params.id;
  if (!security.isValidVideoId(videoId)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "videoIDが正しくありません。",
    });
  }
  try {
    const paramConfig = pickParamConfig(req);
    const [{ values: eduParamData, defaultConfig }, Info] = await Promise.all([
      getAllParams(),
      serverYt.infoGet(videoId),
    ]);
    const ytinfo = eduParamData[paramConfig.id] || "";
    const videosrc = ytinfo
      ? `https://www.youtubeeducation.com/embed/${videoId}${ytinfo}&playlist=${videoId}`
      : `https://www.youtubeeducation.com/embed/${videoId}?playlist=${videoId}`;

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
      watch_next_feed: serverYt.normalizeWatchNextFeed(Info.watch_next_feed),
    };

    const eduParams = fetchConfigs.map(({ id, name }) => ({ id, name }));

    return res.render("tube/umekomi/edu.ejs", {
      videosrc,
      videoInfo,
      videoId,
      eduParams,
      eduParamData,
      currentParamId: paramConfig.id,
      defaultParamName: defaultConfig.name,
    });
  } catch (error) {
    return res.status(500).render("tube/mattev", {
      videoId,
      error: "動画を取得できません",
      details: error && error.message ? String(error.message).slice(0, 200) : "取得エラー",
    });
  }
});

router.get("/nocookie/:id", async (req, res) => {
  const videoId = req.params.id;
  if (!security.isValidVideoId(videoId)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "videoIDが正しくありません。",
    });
  }
  try {
    const videosrc = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&mute=0&rel=0&playlist=${videoId}`;
    const Info = await serverYt.infoGet(videoId);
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
      watch_next_feed: serverYt.normalizeWatchNextFeed(Info.watch_next_feed),
    };

    return res.render("tube/umekomi/nocookie.ejs", { videosrc, videoInfo, videoId });
  } catch (error) {
    return res.status(500).render("tube/mattev", {
      videoId,
      error: "動画を取得できません",
      details: error && error.message ? String(error.message).slice(0, 200) : "取得エラー",
    });
  }
});

module.exports = router;
