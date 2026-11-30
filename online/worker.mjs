import { authRoutes, remindApprovals } from "./auth.mjs";

export default {
  async fetch(request, env) {
    const headers = { "Cache-Control": "no-store" };
    if (request.method !== "GET" || new URL(request.url).pathname !== "/health") {
      try {
        return await authRoutes(request, env) ?? new Response(null, { status: 404, headers });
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
