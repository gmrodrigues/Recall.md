import { escape } from "./auth.mjs";
import { studyApi } from "./study-api.mjs";

const appPages = new Set(["", "quadro", "planos-de-estudo", "cartoes-de-memorizacao", "flashcards", "historico", "cronogramas", "sessoes-de-estudo"]);

export function isInterfaceRoute(path) {
  return appPages.has(path.split("/")[1]) || path === "/index.html" || path.startsWith("/api/");
}

export async function recallInterface(request, env, viewer, admin, { prefix = "", pupil, propose } = {}) {
  const url = new URL(request.url);
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "strict-origin" };
  const path = url.pathname.slice(prefix.length);
  if (path.startsWith("/api/")) return studyApi(request, env, pupil?.email ?? viewer, {
    prefix, guard: pupil ? { tutor: viewer, relationshipId: pupil.id } : undefined, propose,
  });
  if (!viewer) return new Response(null, { status: 303, headers: { ...headers, Location: "/login" } });
  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const asset = await env.ASSETS.fetch(new URL("/index.html", url).href);
  if (!asset.ok) return new Response("Interface temporariamente indisponível.", { status: 503, headers });
  const html = await asset.text();
  const adminLink = admin ? '<a class="nav-item" href="/admin/approvals"><span>✓</span> Autorizações</a>' : "";
  return new Response(html
    .replace("<body>", `<body class="recall-online${pupil ? " tutor-view" : ""}" data-recall-prefix="${prefix}">`)
    .replace('href="/quadro"', `href="${prefix}/quadro"`)
    .replace('<span class="local-pill">', pupil ? '<span class="local-pill tutor-pill">' : '<span class="local-pill">')
    .replace('> Local</span>', pupil ? `> Modo tutor · ${escape(pupil.email)}</span> <a href="/quadro">Voltar ao meu espaço</a>` : '> Online</span>')
    .replace("</nav>", `${adminLink}<a class="nav-item" href="/tutoria">Tutoria</a><a class="nav-item" href="/docs">Documentação</a></nav>`)
    .replace("APRENDIZAGEM LOCAL", pupil ? "ESPAÇO DO PUPILO" : "APRENDIZAGEM ONLINE")
    .replace("Arquivos Markdown locais", '<form method="post" action="/logout"><button class="button secondary">Sair</button></form>')
    .replace("> Local</span>", "> Online</span>"), {
    headers: {
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self' https://api.dailymotion.com; img-src 'self' data: http: https:; media-src http: https:; frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.dailymotion.com; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
