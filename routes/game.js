const express = require("express");
const router = express.Router();
const path = require("path");
const security = require("../server/security.js");

const VIEWS_ROOT = path.join(__dirname, "../views");

router.get("/", (req, res) => {
  res.render("game/home");
});

router.get("/tw", (req, res) => {
  res.render("game/tw");
});

router.get("/games", (req, res) => {
  res.render("game/games/home");
});

router.get("/games/:id", (req, res) => {
  const safeView = security.resolveSafeView(VIEWS_ROOT, "game/games", req.params.id);
  if (!safeView) {
    return res.status(404).render("error.ejs", {
      title: "404 Not found",
      content: "そのページは存在しません。",
    });
  }
  return res.render(safeView);
});

module.exports = router;
