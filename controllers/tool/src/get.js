const express = require("express");
const router = express.Router();
const security = require("../../../server/security.js");

const user_agent =
  process.env.USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4240.198 Safari/537.36";

function decodeTargetUrl(rawParam) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawParam || "");
  } catch {
    throw new Error("無効なURLエンコードです");
  }
  const url = decoded.replace(/\.wakame02\./g, ".").trim();
  if (!url) {
    throw new Error("URLが入力されていません");
  }
  return url;
}

router.get("/gethtml/:Url", async (req, res) => {
  let targetUrl;
  try {
    targetUrl = decodeTargetUrl(req.params.Url);
    await security.validateExternalHttpUrl(targetUrl, { resolveDns: true });
  } catch (error) {
    return res.status(400).send(`<h1>エラー: ${security.escapeHtml(error.message)}</h1>`);
  }

  try {
    const { response, finalUrl } = await security.safeAxiosGet(targetUrl, {
      headers: {
        "User-Agent": user_agent,
        "Accept-Language": "ja;q=1.0,en;q=0.5",
        "Accept-Encoding": "gzip, deflate, br",
      },
      timeout: 8000,
      maxContentLength: 2 * 1024 * 1024,
      responseType: "text",
    });

    const rawBody =
      typeof response.data === "string"
        ? response.data
        : JSON.stringify(response.data ?? "", null, 2);

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(`<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>View Source: ${security.escapeHtml(finalUrl)}</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/google/code-prettify@master/loader/prettify.css">
    <style>
        body {
            color: #d4d4d4;
            font-family: monospace;
            margin: 0;
            padding: 8px;
        }
        pre {
            background-color: #252526;
            padding: 5px;
            border-radius: 5px;
            overflow: auto;
            white-space: pre-wrap;
            word-break: break-word;
            font-size: 12px;
        }
    </style>
</head>
<body onload="PR.prettyPrint()">
    <pre class="prettyprint lang-html linenums">${security.escapeHtml(rawBody)}</pre>
    <script src="https://cdn.jsdelivr.net/gh/google/code-prettify@master/loader/run_prettify.js?skin=sons-of-obsidian"></script>
</body>
</html>`);
  } catch (error) {
    const isBlocked = /許可されていません|無効なURL|リダイレクト/.test(error.message || "");
    const status = isBlocked ? 400 : 502;
    res.status(status).send(`<h1>エラー: ${security.escapeHtml(isBlocked ? error.message : "ページの取得に失敗しました")}</h1>`);
  }
});

router.get("/get/:Url", async (req, res) => {
  let targetUrl;
  try {
    targetUrl = decodeTargetUrl(req.params.Url);
    await security.validateExternalHttpUrl(targetUrl, { resolveDns: true });
  } catch (error) {
    return res.status(400).send(`<h1>エラー: ${security.escapeHtml(error.message)}</h1>`);
  }

  try {
    const { response, finalUrl } = await security.safeAxiosGet(targetUrl, {
      headers: {
        "User-Agent": user_agent,
        "Accept-Language": "ja;q=1.0,en;q=0.5",
        "Accept-Encoding": "gzip, deflate, br",
      },
      timeout: 8000,
      maxContentLength: 2 * 1024 * 1024,
      responseType: "text",
    });

    const baseUrl = new URL(finalUrl);
    let html = typeof response.data === "string" ? response.data : String(response.data ?? "");

    html = html.replace(
      /<a\s+([^>]*?)href="([^"]*?)"([^>]*)>([\s\S]*?)<\/a>/gi,
      (match, beforeHref, rawHref, afterHref, innerText) => {
        const trimmed = String(rawHref || "").trim();
        if (!trimmed || trimmed.startsWith("#")) return match;
        let absoluteUrl;
        try {
          absoluteUrl = new URL(trimmed, baseUrl);
        } catch {
          return match;
        }
        if (absoluteUrl.protocol !== "http:" && absoluteUrl.protocol !== "https:") {
          return `<a ${beforeHref}href="#"${afterHref}>${innerText}</a>`;
        }
        const replacedAbsoluteUrl = absoluteUrl.href.replace(/\./g, ".wakame02.");
        const encoded = encodeURIComponent(replacedAbsoluteUrl);
        return `<a ${beforeHref}href="/tools/html/get/${security.escapeHtml(encoded)}"${afterHref}>${innerText}</a>`;
      }
    );

    // Prevent fetched third-party HTML from executing scripts on this app's origin
    res.setHeader(
      "Content-Security-Policy",
      "sandbox allow-forms; default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline' https: http:; font-src https: data:;"
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(html);
  } catch (error) {
    const isBlocked = /許可されていません|無効なURL|リダイレクト/.test(error.message || "");
    const status = isBlocked ? 400 : 502;
    res.status(status).send(`<h1>エラー: ${security.escapeHtml(isBlocked ? error.message : "ページの取得に失敗しました")}</h1>`);
  }
});

module.exports = router;