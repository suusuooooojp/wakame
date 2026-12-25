const express = require("express");
const router = express.Router();
const path = require("path");
const security = require("../server/security.js");

const VIEWS_ROOT = path.join(__dirname, "../views");

router.get("/", (req, res) => {
  res.render("tools/home");
});

router.get("/page/:id", (req, res) => {
  const safeView = security.resolveSafeView(VIEWS_ROOT, "sandbox/page", req.params.id);
  if (!safeView) {
    return res.status(404).render("error.ejs", {
      title: "404 Not found",
      content: "そのページは存在しません。",
    });
  }
  return res.render(safeView);
});

module.exports = router;