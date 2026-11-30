import { copyFileSync, mkdirSync } from "node:fs";

const assets = new URL("./assets/", import.meta.url);
const files = [
  "index.html", "app.js", "style.css", "material-view.js", "reading-progress.js",
  "video-metadata.js", "flow/model.js", "study-model.js", "study-client.js", "study-ui.js",
];
mkdirSync(new URL("flow/", assets), { recursive: true });
mkdirSync(new URL("src/", assets), { recursive: true });
for (const file of files) copyFileSync(new URL(`../web/${file}`, import.meta.url), new URL(file, assets));
copyFileSync(new URL("../src/material.js", import.meta.url), new URL("src/material.js", assets));

for (const ext of ["js", "css"]) copyFileSync(new URL(`../web/build/schedule-flow.${ext}`, import.meta.url), new URL(`schedule-flow.${ext}`, assets));
