const axios = require("axios");
const express = require("express");
const router = express.Router();
const security = require("../../server/security.js");

async function Getblog(blogId, part) {
  try {
    const response = await axios.get(
      `https://wakameblog.glitch.me/${encodeURIComponent(part)}/${encodeURIComponent(blogId)}.html`,
      { timeout: 8000 }
    );
    return response.data;
  } catch (error) {
    return null;
  }
}

async function GetblogList(part) {
  try {
    const response = await axios.get(
      `https://wakameblog.glitch.me/${encodeURIComponent(part)}.html`,
      { timeout: 8000 }
    );
    return response.data;
  } catch (error) {
    return null;
  }
}

router.get("/blog/:id", async (req, res) => {
  const blogId = req.params.id;
  if (!security.isValidStrictId(blogId, 64)) {
    return res.status(400).send("無効なブログIDです");
  }
  const blogData = await Getblog(blogId, "blog");
  if (blogData) {
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:;");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(blogData);
  }
  return res.status(502).send("ブログ記事の取得に失敗しました");
});

router.get("/l/:id", async (req, res) => {
  const part = req.params.id;
  if (!security.isValidStrictId(part, 64)) {
    return res.status(400).send("無効なリストIDです");
  }
  const blogData = await GetblogList(part);
  if (blogData) {
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:;");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(blogData);
  }
  return res.status(502).send("ブログ記事の取得に失敗しました");
});

module.exports = router;