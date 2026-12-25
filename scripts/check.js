"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const dirsToCheck = ["server.js", "server", "routes", "controllers"];

function collectJsFiles(target) {
  const full = path.join(root, target);
  if (!fs.existsSync(full)) return [];
  const stat = fs.statSync(full);
  if (stat.isFile()) return full.endsWith(".js") ? [full] : [];
  let results = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      results = results.concat(collectJsFiles(path.join(target, entry.name)));
    } else if (entry.name.endsWith(".js")) {
      results.push(path.join(full, entry.name));
    }
  }
  return results;
}

const files = dirsToCheck.flatMap(collectJsFiles);
for (const file of files) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}

console.log(`Syntax check passed for ${files.length} server JavaScript files.`);
