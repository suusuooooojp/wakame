const express = require("express");
const router = express.Router();
const security = require("../../server/security.js");

router.get("/mode/:id", (req, res) => {
  const mode = req.query.mode;
  const videoId = req.params.id;
  if (!security.isValidVideoId(videoId)) {
    return res.status(400).render("error.ejs", {
      title: "400 Bad Request",
      content: "videoIDが正しくありません。",
    });
  }
  if (mode === "normal") {
    return res.redirect(`/wkt/watch/${videoId}`);
  } else if (mode === "edu") {
    return res.redirect(`/wkt/yt/edu/${videoId}`);
  } else if (mode === "nocookie") {
    return res.redirect(`/wkt/yt/nocookie/${videoId}`);
  }
  return res.redirect(`/wkt/watch/${videoId}`);
});

module.exports = router;