const express = require("express");
const router = express.Router();
const scdl = require("soundcloud-downloader").default;
const security = require("../server/security.js");

router.get("/", (req, res) => {
  res.render("music/home", { tracks: [], query: "" });
});

router.get("/s", async (req, res) => {
  const query = req.query.q;
  if (typeof query !== "string" || !query.trim() || query.length > 200) {
    return res.status(400).send("Search query is required");
  }
  try {
    const searchResults = await scdl.search({ query: query.trim(), resourceType: "tracks" });
    const collection = Array.isArray(searchResults && searchResults.collection) ? searchResults.collection : [];
    const tracks = collection.slice(0, 10).map((track) => {
      const rawArt = track.artwork_url ? track.artwork_url.replace("-large", "-t500x500") : "https://via.placeholder.com/500";
      return {
        id: String(track.id || "").replace(/\D/g, ""),
        title: String(track.title || ""),
        username: String(track.user?.username || ""),
        artwork_url: security.safeHttpUrl(rawArt) || "https://via.placeholder.com/500",
      };
    });

    return res.render("music/home", { tracks, query: query.trim() });
  } catch (error) {
    console.error("Error occurred while searching:", error);
    return res.status(500).send("えらー。あらら");
  }
});

router.get("/f", (req, res) => {
  res.render("music/favorite");
});

module.exports = router;