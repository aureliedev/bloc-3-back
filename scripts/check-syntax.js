const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function findJavaScriptFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return findJavaScriptFiles(entryPath);
    return entry.isFile() && entry.name.endsWith(".js") ? [entryPath] : [];
  });
}

for (const file of [...findJavaScriptFiles("services"), ...findJavaScriptFiles("shared")]) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}
