import { authRoutes, remindApprovals } from "./auth.mjs";

export default {
  async fetch(request, env, ctx) {
    const headers = { "Cache-Control": "no-store" };
    const path = new URL(request.url).pathname;
    if (path === "/mcp" || path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-")) {
      const { mcpFetch } = await import("./mcp.mjs");
      return mcpFetch(request, env, ctx);
    }
    if (request.method === "GET" && ["/docs", "/docs/", "/docs/gpt", "/docs/gpt/"].includes(path)) {
      const file = path.startsWith("/docs/gpt") ? "/docs/gpt.html" : "/docs/index.html";
      const asset = await env.ASSETS.fetch(new URL(file, request.url).href);
      const docs = new Response(asset.body, asset);
      docs.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'");
      docs.headers.set("X-Content-Type-Options", "nosniff");
      return docs;
    }
    if (request.method !== "GET" || path !== "/health") {
      try {
        const response = await authRoutes(request, env);
        if (response) return response;
        if (request.method === "GET" && /\.(js|css)$/.test(path) && env.ASSETS) {
          return env.ASSETS.fetch(request);
        }
        return new Response(null, { status: 404, headers });
      } catch {
        return new Response("Recall Online temporariamente indisponível.", { status: 503, headers });
      }
    }

    try {
      const marker = await env.DB.prepare(
        "SELECT marker FROM deployment_probe WHERE id = 1",
      ).first("marker");
      if (marker === "recall-online-pilot") {
        return Response.json({ sha: env.DEPLOY_SHA, d1: "ok" }, { headers });
      }
    } catch {
      // Keep operational details out of the public response.
    }
    return Response.json({ d1: "unavailable" }, { status: 503, headers });
  },
  async scheduled(event, env) {
    await remindApprovals(env, event.scheduledTime);
  },
};
