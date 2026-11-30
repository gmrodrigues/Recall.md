const statuses = ["A estudar", "Estudando", "Praticando", "Em revisão", "Concluído"];
const appPages = new Set(["/", "/quadro", "/cartoes-de-memorizacao", "/flashcards", "/historico"]);

export function isInterfaceRoute(path) {
  return appPages.has(path) || path === "/index.html" || path.startsWith("/api/");
}

export async function recallInterface(request, env, viewer, admin) {
  const url = new URL(request.url);
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "strict-origin" };
  if (url.pathname.startsWith("/api/")) {
    if (!viewer) return Response.json({ error: "Entre novamente para acessar o Recall." }, { status: 401, headers });
    if (url.pathname !== "/api/state" || request.method !== "GET") {
      return Response.json({ error: "Esta operação ainda não está disponível no Recall Online." }, { status: 404, headers });
    }
    return Response.json({
      name: "Meu espaço", statuses, units: [], decks: [], cards: [], attempts: [],
      assessments: [], schedule: null, online: true,
    }, { headers });
  }
  if (!viewer) return new Response(null, { status: 303, headers: { ...headers, Location: "/login" } });
  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const asset = await env.ASSETS.fetch(new URL("/index.html", url).href);
  if (!asset.ok) return new Response("Interface temporariamente indisponível.", { status: 503, headers });
  const html = await asset.text();
  const adminLink = admin ? '<a class="nav-item" href="/admin/approvals"><span>✓</span> Autorizações</a>' : "";
  return new Response(html
    .replace("<body>", '<body class="recall-online">')
    .replace("</nav>", `${adminLink}</nav>`)
    .replace("APRENDIZAGEM LOCAL", "APRENDIZAGEM ONLINE")
    .replace("Arquivos Markdown locais", '<form method="post" action="/logout"><button class="button secondary">Sair</button></form>')
    .replace("> Local</span>", "> Online</span>"), {
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}
