const express = require("express");
const router = express.Router();
const path = require("path");
const security = require("../server/security.js");

const VIEWS_ROOT = path.join(__dirname, "../views");

function renderNotFound(res) {
  return res.status(404).render("error.ejs", {
    title: "404 Not found",
    content: "そのページは存在しません。",
  });
}

// --- ホーム画面 ---
router.get("/", (req, res) => {
  res.render("tools/home");
});

// --- 埋め込み画面 ---
router.get("/emb", (req, res) => {
  res.render("tools/emb");
});

// tool
router.get("/tool/:id", (req, res) => {
  const safeView = security.resolveSafeView(VIEWS_ROOT, "tools/tool", req.params.id);
  if (!safeView) return renderNotFound(res);
  return res.render(safeView);
});

// pro
router.get("/pro/:id", (req, res) => {
  const safeView = security.resolveSafeView(VIEWS_ROOT, "tools/pro", req.params.id);
  if (!safeView) return renderNotFound(res);
  return res.render(safeView);
});

// --- コントローラー ---
router.use("/inv", require("../controllers/tool/src/inv"));
router.use("/html", require("../controllers/tool/src/get"));

module.exports = router;
