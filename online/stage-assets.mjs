import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { marked } from "marked";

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

const docs = new URL("docs/", assets);
mkdirSync(docs, { recursive: true });
const guide = readFileSync(new URL("../docs/gpt/README.md", import.meta.url), "utf8");
const portalPage = (title, content) => `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | Recall Online</title>
  <link rel="stylesheet" href="/docs/portal.css">
</head>
<body>
  <nav aria-label="Recall Online"><a href="/">Recall Online</a> <a href="/docs">Documentação</a></nav>
  <main>${content}</main>
</body>
</html>
`;
writeFileSync(new URL("index.html", docs), portalPage("Documentação", `
  <h1>Documentação do Recall Online</h1>
  <p><a href="/docs/gpt">Conectar o Recall Online a uma IA</a></p>
`));
writeFileSync(new URL("gpt.html", docs), portalPage("Conectar a uma IA", marked.parse(guide)));
copyFileSync(new URL("./docs-portal.css", import.meta.url), new URL("portal.css", docs));
