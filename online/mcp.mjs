import { AuthorizationError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { approvedAccount, escape, page, redirect, session } from "./auth.mjs";
import { granularWriteTools, importSchema, importStudyMaterial, listPlanChapters, metadata } from "./mcp-import.mjs";
import { RecallError } from "../src/core.js";
import { oauthStorage } from "./oauth-storage.mjs";
import { proposeTutoringContent, tutoringContent, tutoringProgress, tutoringPupils } from "./tutoring.mjs";
import { withWorkspace } from "./workspace.mjs";

const scope = "study:read";
const writeScope = "study:write";
const tutorRead = "tutoring:read";
const tutorWrite = "tutoring:write";
const supportedScopes = [scope, writeScope, tutorRead, tutorWrite];
const authPath = "/oauth/authorize";
const headers = { "Cache-Control": "no-store" };
const unauthorized = () => new Response("A conta não está autorizada.", { status: 403, headers });
const toolsMeta = {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { securitySchemes: [{ type: "oauth2", scopes: [scope] }] },
};
const result = data => ({ structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] });

function validateAuthorization(request) {
  return request.codeChallengeMethod === "S256" && /^[\w-]{43}$/.test(request.codeChallenge ?? "")
    && request.scope.every(value => supportedScopes.includes(value));
}

async function authorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  const url = new URL(request.url);
  const email = await session(request, env);
  try {
    if (request.method === "GET" && url.pathname === "/oauth/resume") {
      if (!email || !await approvedAccount(email, env)) return unauthorized();
      const ticket = url.searchParams.get("ticket");
      const pending = await env.DB.prepare("DELETE FROM oauth_continuations WHERE ticket = ? AND expires_at > ? RETURNING query")
        .bind(ticket, Math.floor(Date.now() / 1000)).first();
      return pending ? redirect(authPath + pending.query)
        : page("Solicitação expirada", "<p>Reinicie a conexão no cliente MCP.</p>", 400);
    }
    if (request.method === "GET" && url.pathname === authPath) {
      const parsed = await oauth.parseAuthRequest(request);
      if (!validateAuthorization(parsed) || url.search.length > 8192) {
        return page("Solicitação inválida", "<p>Use OAuth com PKCE S256 e um escopo do Recall Online.</p>", 400);
      }
      if (!email || !await approvedAccount(email, env)) {
        const ticket = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO oauth_continuations VALUES (?, ?, ?)")
          .bind(ticket, url.search, Math.floor(Date.now() / 1000) + 900).run();
        return redirect("/login?oauth=" + ticket);
      }
      if (parsed.scope.length === 0) parsed.scope = [scope];
      const client = await oauth.describeConsent(parsed);
      const consent = await oauth.beginConsent(parsed);
      const response = page("Autorizar acesso ao Recall Online", `
<p><strong>${escape(client.clientName)}</strong> pede acesso à conta ${escape(email)}.</p>
<ul>
${parsed.scope.includes(scope) ? "<li>Ler planos, cartões vencidos e progresso da sua conta.</li>" : ""}
${parsed.scope.includes(writeScope) ? "<li>Criar planos e fichas no seu espaço.</li>" : ""}
${parsed.scope.includes(tutorRead) ? "<li>Listar vínculos ativos e consultar o progresso dos seus pupilos.</li>" : ""}
${parsed.scope.includes(tutorWrite) ? "<li>Enviar propostas de conteúdo aos seus pupilos para aprovação.</li>" : ""}
</ul>
<p>Destino da autorização: <strong>${escape(client.redirectHost)}</strong>.</p>
${client.redirectIsLoopback ? "<p>Continue apenas se tiver iniciado a conexão em um aplicativo neste computador.</p>" : ""}
<form method="post" action="${authPath}">
<input type="hidden" name="handle" value="${escape(consent.handle)}">
<button name="decision" value="approve">Autorizar</button>
<button name="decision" value="deny">Cancelar</button>
</form>`);
      for (const cookie of consent.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
      return response;
    }
    if (request.method === "POST" && url.pathname === authPath) {
      if (request.headers.get("Origin") !== env.PUBLIC_ORIGIN || !email || !await approvedAccount(email, env)) {
        return unauthorized();
      }
      const form = await request.formData();
      const handle = String(form.get("handle") ?? "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 303, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle);
      if (!validateAuthorization(approved.request) || approved.request.scope.length === 0) return unauthorized();
      const grant = await oauth.completeAuthorization({
        request: approved.request, userId: email, metadata: {}, scope: approved.request.scope,
        props: { email }, revokeExistingGrants: false,
      });
      approved.headers.set("Location", grant.redirectTo);
      return new Response(null, { status: 303, headers: approved.headers });
    }
    return new Response(null, { status: 405, headers });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return page("Não foi possível autorizar", "<p>Reinicie a conexão no cliente MCP.</p>", 400);
    }
    return new Response("Autorização temporariamente indisponível.", { status: 503, headers });
  }
}

function registerTools(server, env, email, scopes) {
  const access = (required, run) => {
    if (email && scopes.includes(required)) return run();
    const action = {
      [scope]: "consultar seus dados", [writeScope]: "criar material",
      [tutorRead]: "consultar seus pupilos", [tutorWrite]: "enviar propostas aos seus pupilos",
    }[required];
    const metadata = env.PUBLIC_ORIGIN + "/.well-known/oauth-protected-resource/mcp";
    return {
      isError: true,
      content: [{ type: "text", text: `Autorize sua conta do Recall Online para ${action}.` }],
      _meta: { "mcp/www_authenticate": [`Bearer resource_metadata="${metadata}", scope="${required}"`] },
    };
  };
  const read = run => access(scope, () => withWorkspace(env.DB, email, run));
  const pagination = {
    limit: z.number().int().min(1).max(50).optional(),
    offset: z.number().int().min(0).max(100000).optional(),
  };
  function list(name, config, records) {
    server.registerTool(name, { ...toolsMeta, ...config, inputSchema: pagination },
      ({ limit = 20, offset = 0 }) => read(store => {
        const items = records(store);
        const page = items.slice(offset, offset + limit);
        return result({ items: page, nextOffset: offset + page.length < items.length ? offset + page.length : null });
      }));
  }
  list("listar_planos", {
    title: "Listar planos de estudo", description: "Lista apenas os planos ativos da conta autorizada.",
  }, store => store.deckCatalog().filter(deck => deck.status === "active").map(deck => ({ name: deck.name, ...metadata(deck) })));

  list("cartoes_vencidos", {
    title: "Consultar cartões vencidos", description: "Lista cartões disponíveis para revisão na conta autorizada.",
  }, store => store.reviewQueue({ due: true }).map(({ id, unit, title, deck, front, back, due }) =>
    ({ id, unit, title, deck, front, back, due })));

  server.registerTool("progresso_estudo", {
    ...toolsMeta, title: "Consultar progresso de estudo",
    description: "Resume fichas por status, tentativas, revisões e sessões da conta autorizada.",
    inputSchema: {},
  }, () => read(store => {
    const units = store.list();
    const visible = new Set(units.map(unit => unit.id));
    return result({
      fichas: units.length,
      porStatus: Object.fromEntries([...new Set(units.map(unit => unit.status))]
        .map(status => [status, units.filter(unit => unit.status === status).length])),
      tentativas: store.events("attempts").filter(event => visible.has(event.unit)).length,
      revisoes: store.events("reviews").filter(event => visible.has(event.unit)).length,
      cartoesVencidos: store.reviewQueue({ due: true }).length,
      sessoes: store.studySessions().length,
    });
  }));
  server.registerTool("listar_capitulos", {
    ...toolsMeta, title: "Listar capítulos e fichas de um plano",
    description: "Mostra os capítulos temáticos na ordem de estudo, suas fichas e as fichas avulsas do plano.",
    inputSchema: { plan: z.string().trim().min(1).max(120) },
  }, ({ plan }) => read(store => result(listPlanChapters(store, plan))));
  const relationship = { vinculo_id: z.uuid().describe("ID do vínculo ativo retornado por listar_pupilos.") };
  const tutorTools = [
    ["listar_pupilos", "Listar pupilos", "Lista somente os pupilos com tutoria ativa nesta conta.",
      tutorRead, pagination, ({ limit = 20, offset = 0 }) => tutoringPupils(env, email, limit, offset)],
    ["progresso_pupilo", "Consultar progresso do pupilo", "Mostra as fichas, versões e o progresso de leitura, prática e revisão de um pupilo ativo.",
      tutorRead, { ...relationship, ...pagination }, ({ vinculo_id, limit = 20, offset = 0 }) =>
        tutoringProgress(env, email, vinculo_id, limit, offset)],
    ["propor_conteudo_pupilo", "Enviar proposta de conteúdo ao pupilo",
      "Propõe ficha nova ou edição para aprovação do pupilo. Para editar, informe ficha_id e versao de progresso_pupilo.",
      tutorWrite, {
        ...relationship,
        proposta_id: z.uuid().describe("Gere um UUID por proposta. Reutilize o mesmo UUID e conteúdo em caso de repetição."),
        ficha_id: z.string().regex(/^RCL-\d+$/).optional(),
        versao: z.string().min(1).max(128).optional(),
        conteudo: tutoringContent.describe("Título, descrição, páginas, fontes, questões ou cartões. Para editar, envie somente os campos alterados."),
      }, async ({ vinculo_id, proposta_id, ficha_id, versao, conteudo }) => {
        const proposal = await proposeTutoringContent(env, email, vinculo_id, {
          proposalId: proposta_id, unitId: ficha_id ?? null, version: versao ?? null, content: conteudo,
        });
        return { proposta_id: proposal.id, estado: proposal.state, ficha_id: proposal.unitId };
      }],
  ];
  for (const [name, title, description, required, inputSchema, run] of tutorTools) {
    server.registerTool(name, {
      title, description, inputSchema,
      annotations: { ...toolsMeta.annotations, readOnlyHint: required === tutorRead },
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [required] }] },
    }, async input => {
      try { return await access(required, async () => result(await run(input))); }
      catch (error) {
        if (!(error instanceof RecallError)) throw error;
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  }
  const writeTools = [[
    "importar_material", "Importar material de estudo em lote",
    "Organiza cursos como plano → capítulos temáticos → fichas de estudo → questões e cartões de memorização. Use chapters para agrupar fichas por assunto; modules no nível do plano cria fichas avulsas. Também acrescenta material a fichas existentes. Use quando o usuário pedir para cadastrar material. Reenvie a mesma request_id para repetir um lote sem duplicar.",
    importSchema, importStudyMaterial,
  ], ...granularWriteTools];
  for (const [name, title, description, inputSchema, write] of writeTools) {
    server.registerTool(name, {
      title, description, inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [writeScope] }] },
    }, async input => {
      try {
        return await access(writeScope, () => withWorkspace(env.DB, email, store => result(write(store, input))));
      } catch (error) {
        if (!(error instanceof RecallError)) throw error;
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  }
}

async function serveMcp(request, env, email, scopes = [], message) {
  const server = new McpServer({ name: "Recall Online", version: "1.0.0" });
  registerTools(server, env, email, scopes);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  const response = await transport.handleRequest(request, message ? { parsedBody: message } : undefined);
  const uncached = new Response(response.body, response);
  uncached.headers.set("Cache-Control", "no-store");
  return uncached;
}

const publicMethods = new Set(["initialize", "notifications/initialized", "ping", "tools/list", "tools/call"]);

async function publicMessage(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) {
        await reader.cancel();
        return null;
      }
      raw += decoder.decode(value, { stream: true });
    }
    const message = JSON.parse(raw + decoder.decode());
    return message?.jsonrpc === "2.0" && publicMethods.has(message.method) ? message : null;
  } catch {
    return null;
  }
}

const apiHandler = {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== "/mcp") return new Response(null, { status: 404 });
    const email = ctx.props?.email;
    if (typeof email !== "string" || !await approvedAccount(email, env)) return unauthorized();
    return serveMcp(request, env, email, ctx.auth.scope);
  },
};

function withChatGPTCors(response, origin) {
  if (!origin) return response;
  const cors = new Response(response.body, response);
  cors.headers.set("Access-Control-Allow-Origin", origin);
  cors.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  cors.headers.append("Vary", "Origin");
  return cors;
}

export async function mcpFetch(request, env, ctx) {
  const url = new URL(request.url);
  if (url.origin !== env.PUBLIC_ORIGIN) return new Response(null, { status: 404, headers });
  const origin = request.headers.get("Origin");
  const publicApi = url.pathname === "/mcp" || url.pathname === "/oauth/register"
    || url.pathname === "/oauth/token" || url.pathname.startsWith("/.well-known/oauth-");
  const chatGPTOrigin = publicApi && origin === "https://chatgpt.com" ? origin : null;
  if (url.pathname === "/mcp" && origin && origin !== url.origin && !chatGPTOrigin) {
    return new Response(null, { status: 403, headers });
  }
  if (request.method === "OPTIONS" && chatGPTOrigin) {
    return withChatGPTCors(new Response(null, { status: 204, headers: {
      ...headers,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id",
    } }), chatGPTOrigin);
  }
  if (url.pathname === "/mcp" && request.method === "POST" && !request.headers.has("Authorization")
    && request.headers.get("Content-Type")?.startsWith("application/json")) {
    const message = await publicMessage(request);
    if (message) return withChatGPTCors(await serveMcp(request, env, null, [], message), chatGPTOrigin);
  }
  const provider = new OAuthProvider({
    apiRoute: "/mcp", apiHandler, defaultHandler: { fetch: authorize },
    authorizeEndpoint: authPath, tokenEndpoint: "/oauth/token", clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: supportedScopes, requiredScopes: [scope],
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: { resource: env.PUBLIC_ORIGIN + "/mcp", authorization_servers: [env.PUBLIC_ORIGIN] },
    accessTokenTTL: 900, refreshTokenTTL: 604800,
  });
  const response = await provider.fetch(request, { ...env, OAUTH_KV: oauthStorage(env.DB) }, ctx);
  if (url.pathname === "/mcp" && request.method === "GET" && response.status === 401
    && request.headers.get("Accept")?.includes("text/html")) {
    const guide = page("Conectar uma IA ao Recall Online",
      '<p>Este endereço é um endpoint MCP. Adicione-o a um cliente MCP compatível e entre com sua conta do Recall usando OAuth.</p><p><a href="/docs/gpt">Ver o guia de conexão</a></p>', 401);
    guide.headers.set("WWW-Authenticate", response.headers.get("WWW-Authenticate"));
    return guide;
  }
  return withChatGPTCors(response, chatGPTOrigin);
}
