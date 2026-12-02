#!/usr/bin/env bash
set -euo pipefail

npm run build
node online/stage-assets.mjs
state_dir=$(mktemp -d)
server_pid=
trap 'status=$?; if ((status)) && [[ -f "$state_dir/server.log" ]]; then cat "$state_dir/server.log"; fi; if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; fi; rm -r "$state_dir"' EXIT

wrangler=./node_modules/.bin/wrangler
config=online/wrangler.jsonc
port=16423
"$wrangler" d1 migrations apply DB --local --persist-to "$state_dir" --config "$config"
"$wrangler" dev --local --infer-origin-from-routes=false --persist-to "$state_dir" --port "$port" --config "$config" \
  --var DEPLOY_SHA:local --var MASTER_LOGIN:owner@example.test --var PUBLIC_ORIGIN:http://localhost:16423 \
  --var LOGIN_JWT_SECRET:local-smoke-secret-for-testing-only > "$state_dir/server.log" 2>&1 &
server_pid=$!
if ! curl -fsS --retry 15 --retry-connrefused --retry-delay 1 --max-time 5 \
  "http://localhost:$port/health" -o "$state_dir/health.json"; then
  cat "$state_dir/server.log"
  exit 1
fi
curl -fsS "http://localhost:$port/docs" -o "$state_dir/docs.html"
curl -fsS "http://localhost:$port/docs/gpt" -o "$state_dir/gpt.html"
grep -q 'href="/docs/gpt"' "$state_dir/docs.html"
grep -q '<h2>ChatGPT web</h2>' "$state_dir/gpt.html"

node --input-type=module - "$state_dir/health.json" <<'JS'
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "./online/worker.mjs";
import { JSDOM } from "jsdom";
import { runApp } from "./test/run-web-app.js";

assert.deepEqual(JSON.parse(readFileSync(process.argv[2], "utf8")), { sha: "local", d1: "ok" });
const request = new Request("https://example.test/health");
const reply = await worker.fetch(request, { DB: { prepare() { throw new Error("D1"); } } });
assert.equal(reply.status, 503);
assert.deepEqual(await reply.json(), { d1: "unavailable" });
assert.equal((await worker.fetch(new Request("https://example.test/missing"), {})).status, 404);
const origin = "http://localhost:16423";
const local = origin;
function cookie(email) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ sub: email, aud: origin, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
  const body = `${header}.${claims}`;
  const signature = createHmac("sha256", "local-smoke-secret-for-testing-only").update(body).digest("base64url");
  return `__Host-recall=${body}.${signature}`;
}
const post = await fetch(local + "/api/units", {
  method: "POST",
  headers: { Cookie: cookie("learner@example.test"), Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify({ title: "Ficha de teste", cards: [{ front: "Frente", back: "Verso" }] }),
});
assert.equal(post.status, 201, await post.clone().text());
const learnerState = await fetch(local + "/api/state", { headers: { Cookie: cookie("learner@example.test") } });
assert.equal((await learnerState.json()).cards[0].front, "Frente");
const masterState = await fetch(local + "/api/state", { headers: { Cookie: cookie("owner@example.test") } });
assert.deepEqual((await masterState.json()).units, []);
const resource = origin + "/mcp";
const discovery = await fetch(resource);
assert.equal(discovery.status, 401);
const browserNotice = await fetch(resource, { headers: { Accept: "text/html" } });
assert.equal(browserNotice.status, 401);
assert.equal(browserNotice.headers.get("WWW-Authenticate"), discovery.headers.get("WWW-Authenticate"));
assert.match(await browserNotice.text(), /href="\/docs\/gpt"/);
const metadataUrl = discovery.headers.get("WWW-Authenticate").match(/resource_metadata="([^"]+)"/)[1];
const metadata = await (await fetch(metadataUrl)).json();
assert.equal(metadata.resource, resource);
assert.deepEqual(metadata.authorization_servers, [origin]);
const anonymousRpc = (method, params) => fetch(resource, {
  method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});
const publicInitialize = await anonymousRpc("initialize", {
  protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "public smoke", version: "1" },
});
assert.equal(publicInitialize.status, 200, await publicInitialize.clone().text());
const publicList = await (await anonymousRpc("tools/list")).json();
const task = { request_id: "tool-smoke", plan: "Plano granular" };
const granular = {
  criar_plano: { ...task, description: "Formação", estimated_hours: 180 },
  criar_deck: { request_id: "deck-smoke", name: "Plano granular" },
  criar_material: { ...task, request_id: "material-smoke", title: "Módulo", description: "[Guia](https://example.com/guia_(edicao))", material: [
    { title: "Leitura", sections: [{ text: "Material inicial" }] },
  ] },
  criar_cartoes_em_lote: { ...task, request_id: "card-smoke", unit_id: "RCL-2",
    cards: [{ front: "Pergunta", back: "Resposta" }] },
  criar_questoes_em_lote: { ...task, request_id: "question-smoke", unit_id: "RCL-2",
    questions: [{ type: "text", prompt: "Questão", answer: "Referência", source: "[Fonte oficial](https://example.com/quiz)" }] },
  organizar_capitulo: { ...task, request_id: "chapter-smoke", title: "Arquitetura", unit_ids: ["RCL-2"] },
  atualizar_plano: { ...task, request_id: "update-smoke", description: "Formação revisada" },
};
const tutorId = "8ea54ae4-6415-4dde-b2ef-166746148dc0";
const tutorTools = {
  listar_pupilos: {},
  progresso_pupilo: { vinculo_id: tutorId },
  propor_conteudo_pupilo: { vinculo_id: tutorId, proposta_id: tutorId, conteudo: { title: "Tutor" } },
};
assert.equal(publicList.result.tools.length, 15);
for (const tool of publicList.result.tools) {
  const isWrite = ["importar_material", "propor_conteudo_pupilo"].includes(tool.name) || Object.hasOwn(granular, tool.name);
  const expectedScope = Object.hasOwn(tutorTools, tool.name)
    ? (isWrite ? "tutoring:write" : "tutoring:read") : (isWrite ? "study:write" : "study:read");
  assert.deepEqual(tool._meta.securitySchemes, [{ type: "oauth2", scopes: [expectedScope] }]);
  const args = granular[tool.name] ?? tutorTools[tool.name] ?? (tool.name === "listar_capitulos" ? { plan: task.plan } : undefined) ?? (isWrite ? { request_id: "public-denied", plan: "Plano anônimo" } : {});
  const { result } = await (await anonymousRpc("tools/call", { name: tool.name, arguments: args })).json();
  assert.equal(result.isError, true);
  assert.match(result._meta["mcp/www_authenticate"][0], new RegExp(expectedScope));
  assert.equal(result.structuredContent, undefined);
}
const oauth = await (await fetch(origin + "/.well-known/oauth-authorization-server")).json();
assert.ok(oauth.code_challenge_methods_supported.includes("S256"));
assert.equal(oauth.client_id_metadata_document_supported, true);
const cors = await fetch(resource, { method: "OPTIONS", headers: { Origin: "https://chatgpt.com",
  "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
assert.equal(cors.status, 204);
assert.equal(cors.headers.get("Access-Control-Allow-Origin"), "https://chatgpt.com");
assert.equal((await fetch(resource, { headers: { Origin: "https://other.example" } })).status, 403);
const chatgptTools = await fetch(resource, {
  method: "POST", headers: { Origin: "https://chatgpt.com", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});
assert.equal(chatgptTools.headers.get("Access-Control-Allow-Origin"), "https://chatgpt.com");
assert.equal((await chatgptTools.json()).result.tools.length, 15);
const redirectUri = "http://127.0.0.1:18181/callback";
const registration = await fetch(oauth.registration_endpoint, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_name: "Teste local Recall", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
  }),
});
assert.equal(registration.status, 201, await registration.clone().text());
const { client_id } = await registration.json();
const verifier = "recall-local-verifier-with-enough-characters-123";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const authUrl = oauth.authorization_endpoint + "?" + new URLSearchParams({
  client_id, redirect_uri: redirectUri, response_type: "code", scope: "study:read",
  state: "local-test-state", code_challenge: challenge, code_challenge_method: "S256", resource,
});
const anonymousConsent = await fetch(authUrl, { redirect: "manual" });
assert.equal(anonymousConsent.status, 303);
assert.match(anonymousConsent.headers.get("Location"), /^\/login\?oauth=/);
const invalidAccount = await fetch(authUrl, { headers: { Cookie: cookie("learner@example.test") }, redirect: "manual" });
assert.equal(invalidAccount.status, 303);
async function getGrant(url) {
  const received = await fetch(url, { headers: { Cookie: cookie("owner@example.test") } });
  assert.equal(received.status, 200, await received.clone().text());
  const html = await received.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)[1];
  const cookies = [cookie("owner@example.test"), ...received.headers.getSetCookie().map(value => value.split(";")[0])].join("; ");
  const consent = await fetch(oauth.authorization_endpoint, {
    method: "POST", redirect: "manual", headers: { Cookie: cookies, Origin: origin },
    body: new URLSearchParams({ handle, decision: "approve" }),
  });
  assert.equal(consent.status, 303, await consent.clone().text());
  const callback = new URL(consent.headers.get("Location"));
  assert.equal(callback.searchParams.get("state"), "local-test-state");
  const code = callback.searchParams.get("code");
  assert.ok(code);
  const tokenResponse = await fetch(oauth.token_endpoint, {
    method: "POST",
    body: new URLSearchParams({
      client_id, grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, resource,
    }),
  });
  assert.equal(tokenResponse.status, 200, await tokenResponse.clone().text());
  return { ...await tokenResponse.json(), consent: html };
}
const { access_token, refresh_token } = await getGrant(authUrl);
assert.ok(refresh_token);
const rpc = (method, params, token = access_token) => fetch(resource, {
  method: "POST",
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
    Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});
const initialize = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
assert.equal(initialize.status, 200, await initialize.clone().text());
const listed = await (await rpc("tools/list")).json();
assert.deepEqual(listed.result.tools.map(tool => tool.name), ["listar_planos", "cartoes_vencidos", "progresso_estudo", "listar_capitulos", ...Object.keys(tutorTools), "importar_material", ...Object.keys(granular)]);
assert.deepEqual(listed.result.tools[0]._meta.securitySchemes[0].scopes, ["study:read"]);
for (const name of ["listar_planos", "cartoes_vencidos", "progresso_estudo"]) {
  const call = await (await rpc("tools/call", { name, arguments: {} })).json();
  assert.ok(call.result.structuredContent, JSON.stringify(call));
  assert.equal(call.result.structuredContent.fichas ?? call.result.structuredContent.items.length, 0);
}
const input = {
  request_id: "godot-module-01",
  plan: "Godot piloto",
  modules: [{
    title: "Cenas e nós",
    questions: [{ type: "choice", prompt: "Qual tipo integra a árvore?", options: ["Node", "Resource"], answer: 0 }],
    cards: [{ front: "O que representa uma cena empacotada?", back: "PackedScene" }],
  }],
};
const deniedWrite = await (await rpc("tools/call", { name: "importar_material", arguments: input })).json();
assert.equal(deniedWrite.result.isError, true);
assert.match(deniedWrite.result._meta["mcp/www_authenticate"][0], /study:write/);
const writeUrl = new URL(authUrl);
writeUrl.searchParams.set("scope", "study:write");
const writeGrant = await getGrant(writeUrl);
assert.match(writeGrant.consent, /Criar planos e fichas/);
assert.equal(writeGrant.scope, "study:write");
const imported = await (await rpc("tools/call", { name: "importar_material", arguments: input }, writeGrant.access_token)).json();
assert.equal(imported.result.structuredContent.cards, 1, JSON.stringify(imported));
const replay = await (await rpc("tools/call", { name: "importar_material", arguments: input }, writeGrant.access_token)).json();
assert.equal(replay.result.structuredContent.replay, true);
const deniedRead = await (await rpc("tools/call", { name: "listar_planos", arguments: {} }, writeGrant.access_token)).json();
assert.equal(deniedRead.result.isError, true);
const rejected = await (await rpc("tools/call", { name: "importar_material", arguments: {
  request_id: "atomic", plan: "Plano que não deve existir", modules: [{ title: "Não gravar" }],
  additions: [{ unit_id: "RCL-999", cards: [{ front: "Frente", back: "Verso" }] }],
} }, writeGrant.access_token)).json();
assert.equal(rejected.result.isError, true);
const finalState = await (await fetch(local + "/api/state", { headers: { Cookie: cookie("owner@example.test") } })).json();
assert.equal(finalState.units.length, 1);
assert.equal(finalState.cards.length, 1);
assert.deepEqual(finalState.decks.map(deck => deck.name), ["Godot piloto"]);
const otherState = await (await fetch(local + "/api/state", { headers: { Cookie: cookie("learner@example.test") } })).json();
assert.equal(otherState.units.length, 1);
assert.equal(otherState.units[0].title, "Ficha de teste");
for (const [name, args] of Object.entries(granular)) {
  const denied = await (await rpc("tools/call", { name, arguments: args })).json();
  assert.equal(denied.result.isError, true);
  assert.match(denied.result._meta["mcp/www_authenticate"][0], /study:write/);
  const added = await (await rpc("tools/call", { name, arguments: args }, writeGrant.access_token)).json();
  assert.ok(added.result.structuredContent, JSON.stringify(added));
  assert.equal(added.result.structuredContent.replay, false);
  const retry = await (await rpc("tools/call", { name, arguments: args }, writeGrant.access_token)).json();
  assert.equal(retry.result.structuredContent.replay, true);
}
const granularState = await (await fetch(local + "/api/state", { headers: { Cookie: cookie("owner@example.test") } })).json();
const granularUnit = granularState.units.find(unit => unit.deck === "Plano granular");
assert.equal(granularUnit.material[0].sections[0].text, "Material inicial");
assert.equal(granularUnit.cards.length, 1);
assert.equal(granularUnit.questions.length, 1);
assert.equal(granularState.decks.find(deck => deck.name === "Plano granular").estimated_hours, 180);
assert.equal(granularState.decks.find(deck => deck.name === "Plano granular").description, "Formação revisada");
const callChapterTool = async (name, args, token = writeGrant.access_token) => (await (await rpc("tools/call",
  { name, arguments: args }, token)).json()).result;
const grouped = await callChapterTool("listar_capitulos", { plan: task.plan }, access_token);
assert.equal(grouped.structuredContent.chapters[0].title, "Arquitetura");
assert.deepEqual(grouped.structuredContent.chapters[0].units.map(unit => unit.id), [granularUnit.id]);
assert.deepEqual(grouped.structuredContent.ungrouped, []);
const chapterBatch = { request_id: "course-chapter-batch", plan: "Curso por temas", chapters: [
  { title: "Fundamentos", modules: [{ title: "Nós" }, { title: "Cenas" }] },
  { title: "Renderização", modules: [{ title: "Materiais" }] },
] };
const chapterImport = await callChapterTool("importar_material", chapterBatch);
assert.deepEqual(chapterImport.structuredContent.chapters.map(chapter => chapter.title), ["Fundamentos", "Renderização"]);
assert.equal((await callChapterTool("importar_material", chapterBatch)).structuredContent.replay, true);
const chaptersRead = await callChapterTool("listar_capitulos", { plan: chapterBatch.plan }, access_token);
assert.deepEqual(chaptersRead.structuredContent.chapters.map(chapter => chapter.units.map(unit => unit.title)),
  [["Nós", "Cenas"], ["Materiais"]]);
assert.equal((await callChapterTool("organizar_capitulo", {
  ...task, request_id: "foreign-chapter", title: "Outro grupo", unit_ids: chapterImport.structuredContent.chapters[0].unit_ids,
})).isError, true);
const chapterId = chaptersRead.structuredContent.chapters[0].id;
const extended = await callChapterTool("importar_material", {
  request_id: "extend-chapter", plan: chapterBatch.plan, chapters: [{ title: "Fundamentos", chapter_id: chapterId,
    modules: [{ title: "Sinais" }] }],
});
assert.equal(extended.structuredContent.chapters[0].unit_ids.length, 3);
const trackedHref = "https://example.com/guia_(edicao)";
const trackedEndpoint = local + "/api/units/" + granularUnit.id + "/material-links";
const tracked = await fetch(trackedEndpoint, {
  method: "POST", headers: { Cookie: cookie("owner@example.test"), Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify({ url: trackedHref, page: granularUnit.material[0].id, startedAt: Date.now() - 250, completed: true }),
});
assert.equal(tracked.status, 201, await tracked.clone().text());
const visits = await (await fetch(trackedEndpoint, { headers: { Cookie: cookie("owner@example.test") } })).json();
assert.equal(visits[0].url, trackedHref);
assert.ok(visits[0].completedAt);
const quizHtml = await (await fetch(origin + "/", { headers: { Cookie: cookie("owner@example.test") } })).text();
const quizWindow = new JSDOM(quizHtml, { url: origin + "/quadro", runScripts: "outside-only" }).window;
try {
  let opened;
  quizWindow.open = url => { opened = url; };
  quizWindow.fetch = (path, opts) => fetch(origin + path, {
    ...opts, headers: { ...opts?.headers, Origin: origin, Cookie: cookie("owner@example.test") },
  });
  quizWindow.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  quizWindow.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new quizWindow.Event("close")); };
  const pick = selector => quizWindow.document.querySelector(selector);
  const deadline = Date.now() + 5000;
  const waitFor = async predicate => {
    while (!predicate()) {
      assert.ok(Date.now() < deadline, pick("#toast").textContent);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const confirm = label => Array.from(quizWindow.document.querySelectorAll("#external-reading-dialog button"))
    .find(button => button.textContent.trim() === label).click();
  await runApp(quizWindow);
  pick(`[data-unit="${granularUnit.id}"]`).click();
  await waitFor(() => pick('[data-tab="quiz"]'));
  pick('[data-tab="quiz"]').click();
  pick("#quiz-form textarea").value = "Meu rascunho";
  const source = pick("#quiz-form .source a");
  assert.equal(source.textContent, "Fonte oficialVisitado");
  assert.equal(source.href, "https://example.com/quiz");
  source.click();
  confirm("Abrir material");
  assert.equal(opened, source.href);
  confirm("Concluí");
  await waitFor(() => !source.querySelector(".material-link-state").hidden);
  assert.equal(pick("#quiz-form textarea").value, "Meu rascunho");
  const saved = await (await fetch(trackedEndpoint, { headers: { Cookie: cookie("owner@example.test") } })).json();
  assert.ok(saved.some(entry => entry.url === source.href && entry.completedAt));
} finally { quizWindow.close(); }
const owner = "owner@example.test";
const learner = "learner@example.test";
const tutorRequest = (path, email, fields) => fetch(origin + path, {
  method: fields ? "POST" : "GET", redirect: "manual",
  headers: { Cookie: cookie(email), ...(fields ? { Origin: origin } : {}) },
  body: fields ? new URLSearchParams(fields) : undefined,
});
const tutoringUrl = new URL(authUrl);
tutoringUrl.searchParams.set("scope", "tutoring:read tutoring:write");
const tutoringGrant = await getGrant(tutoringUrl);
assert.match(tutoringGrant.consent, /progresso dos seus pupilos/);
assert.match(tutoringGrant.consent, /propostas de conteúdo aos seus pupilos/);
const tutorCall = async (name, args, token = tutoringGrant.access_token) =>
  (await (await rpc("tools/call", { name, arguments: args }, token)).json()).result;
assert.equal((await tutorCall("listar_pupilos", {}, access_token)).isError, true);
await tutorRequest("/login", learner, { email: learner });
await tutorRequest("/admin/approvals", owner, { email: learner });
const invitePathFor = async (path, email) => {
  const response = await tutorRequest(path, email, {});
  assert.equal(response.status, 200, await response.clone().text());
  return new URL((await response.text()).match(/aria-label="Link do convite"[^>]+value="([^"]+)"/)[1]).pathname;
};
const invitePath = await invitePathFor("/tutoria/convidar", owner);
assert.equal((await tutorCall("listar_pupilos", {})).structuredContent.items.length, 0);
assert.equal((await tutorRequest(invitePath, owner, {})).status, 404);
assert.equal((await tutorRequest(invitePath, learner)).status, 200);
assert.equal((await tutorRequest(invitePath, learner, {})).status, 303);
assert.equal((await tutorRequest(invitePath, learner, {})).status, 404);
const [{ vinculo_id }] = (await tutorCall("listar_pupilos", {})).structuredContent.items;
const pupilPath = "/tutoria/pupilo/" + vinculo_id;
assert.equal((await tutorRequest(pupilPath, learner)).status, 404);
assert.match(await (await tutorRequest(pupilPath, owner)).text(), /Ficha de teste/);
assert.match(await (await tutorRequest("/", learner)).text(), /href="\/tutoria"/);
const [ficha] = (await tutorCall("progresso_pupilo", { vinculo_id })).structuredContent.fichas;
assert.equal(ficha.titulo, "Ficha de teste");
const proposal = { vinculo_id, proposta_id: tutorId, conteudo: { title: "Ficha proposta pelo tutor" } };
assert.equal((await tutorCall("propor_conteudo_pupilo", proposal, writeGrant.access_token)).isError, true);
assert.equal((await tutorCall("propor_conteudo_pupilo", proposal)).structuredContent.estado, "pending");
assert.equal((await tutorCall("propor_conteudo_pupilo", proposal)).structuredContent.estado, "pending");
const proposalPath = "/tutoria/proposta/" + tutorId;
assert.equal((await tutorRequest(proposalPath, owner, { decision: "approve" })).status, 404);
const pupilState = async () => (await (await tutorRequest("/api/state", learner)).json()).units;
assert.equal((await pupilState()).length, 1);
assert.match(await (await tutorRequest(proposalPath, learner)).text(), /Ficha proposta pelo tutor/);
assert.equal((await tutorRequest(proposalPath, learner, { decision: "approve" })).status, 303);
assert.equal((await pupilState()).length, 2);
const draft = { ...proposal, proposta_id: "8ea54ae4-6415-4dde-b2ef-166746148dc1", ficha_id: ficha.id, versao: ficha.versao };
assert.equal((await tutorCall("propor_conteudo_pupilo", {
  ...draft, conteudo: { status: "Concluído" },
})).isError, true);
assert.equal((await tutorCall("propor_conteudo_pupilo", {
  ...draft, conteudo: { description: "Edição do tutor" },
})).structuredContent.estado, "pending");
assert.equal((await tutorRequest("/tutoria/proposta/" + draft.proposta_id, learner, { decision: "approve" })).status, 303);
const revisedPupilUnit = (await pupilState()).find(unit => unit.id === ficha.id);
assert.equal(revisedPupilUnit.description, "Edição do tutor");
assert.equal(revisedPupilUnit.status, ficha.status);
assert.equal((await tutorCall("propor_conteudo_pupilo", {
  ...draft, proposta_id: crypto.randomUUID(), conteudo: { description: "Versão antiga" },
})).isError, true);
const rejectedProposal = { ...proposal, proposta_id: crypto.randomUUID(), conteudo: { title: "Ficha a recusar" } };
assert.equal((await tutorCall("propor_conteudo_pupilo", rejectedProposal)).structuredContent.estado, "pending");
assert.equal((await tutorRequest("/tutoria/proposta/" + rejectedProposal.proposta_id, learner, { decision: "reject" })).status, 303);
assert.equal((await pupilState()).length, 2);
assert.equal((await tutorRequest("/tutoria/vinculo/" + vinculo_id + "/encerrar", learner, {})).status, 303);
assert.equal((await tutorCall("progresso_pupilo", { vinculo_id })).isError, true);
assert.equal((await tutorCall("propor_conteudo_pupilo", proposal)).isError, true);
const openTutorInvite = await invitePathFor("/tutoria/pedir", learner);
assert.equal((await tutorRequest(openTutorInvite, learner, {})).status, 404);
assert.match(await (await tutorRequest(openTutorInvite, owner)).text(), /Aceitar ser tutor de learner@example.test/);
const accepts = await Promise.all([tutorRequest(openTutorInvite, owner, {}), tutorRequest(openTutorInvite, owner, {})]);
assert.equal(accepts.filter(response => response.status === 303).length, 1);
assert.equal((await tutorRequest(openTutorInvite, owner, {})).status, 404);
const [reopened] = (await tutorCall("listar_pupilos", {})).structuredContent.items;
assert.equal(reopened.pupilo, learner);
assert.notEqual(reopened.vinculo_id, vinculo_id);
const scoped = "/tutoria/pupilo/" + reopened.vinculo_id;
const scopedApi = (email, path, method = "GET", body) => fetch(origin + scoped + "/api" + path, {
  method, headers: { Cookie: cookie(email), Origin: origin, "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const tutorHtml = await (await tutorRequest(scoped + "/quadro", owner)).text();
assert.match(tutorHtml, /Modo tutor/);
assert.equal((await scopedApi(learner, "/state")).status, 404);
const scopedState = await (await scopedApi(owner, "/state")).json();
assert.deepEqual(scopedState.units.map(unit => unit.title), (await pupilState()).map(unit => unit.title));
const scopedUnit = scopedState.units.find(unit => unit.id === ficha.id);
assert.equal((await scopedApi(owner, "/units/" + scopedUnit.id, "PATCH", {
  version: scopedUnit.version, status: "Concluído",
})).status, 403);
assert.equal((await scopedApi(owner, "/material/progress", "POST", { entries: [] })).status, 403);
const scopedEdit = await scopedApi(owner, "/units/" + scopedUnit.id, "PATCH", {
  version: scopedUnit.version, material: [{ title: "Nova página proposta", sections: [{ text: "Material https://example.com/pupilo" }] }],
});
assert.equal(scopedEdit.status, 202, await scopedEdit.clone().text());
const { proposalId: editId } = await scopedEdit.json();
assert.equal((await pupilState()).find(unit => unit.id === ficha.id).material, undefined);
assert.equal((await tutorRequest("/tutoria/proposta/" + editId, learner, { decision: "approve" })).status, 303);
assert.equal((await pupilState()).find(unit => unit.id === ficha.id).material[0].title, "Nova página proposta");
const scopedNew = await scopedApi(owner, "/units", "POST", { title: "Nova ficha pelo quadro" });
assert.equal(scopedNew.status, 202, await scopedNew.clone().text());
assert.equal((await pupilState()).length, 2);
const browser = new JSDOM(tutorHtml, { url: origin + scoped + "/quadro", runScripts: "outside-only" });
try {
  const w = browser.window;
  const select = selector => w.document.querySelector(selector);
  w.fetch = (path, opts) => {
    assert.ok(path.startsWith(scoped + "/api/"), path);
    return fetch(origin + path, { ...opts, headers: { ...opts?.headers, Origin: origin, Cookie: cookie(owner) } });
  };
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
  await runApp(w);
  assert.equal(select(".study-card").draggable, false);
  let tutorOpened;
  w.open = url => { tutorOpened = url; };
  select(`[data-unit="${ficha.id}"]`).click();
  const linkDeadline = Date.now() + 5000;
  while (!select("#unit-body a[data-reading-link]")) {
    assert.ok(Date.now() < linkDeadline, select("#toast").textContent);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  select("#unit-body a[data-reading-link]").click();
  const external = select("#external-reading-dialog");
  assert.ok(external.open);
  assert.match(external.textContent, /conclusão desta leitura é registrada pelo pupilo/);
  Array.from(external.querySelectorAll("button")).find(button => button.textContent === "Abrir material").click();
  assert.equal(tutorOpened, "https://example.com/pupilo");
  assert.equal(external.open, false);
  assert.equal((await (await scopedApi(owner, "/units/" + ficha.id + "/material-links")).json()).length, 0);
  select("#detail").close();
  select('[data-action="create"]').click();
  const form = select("#edit-form");
  assert.equal(form.elements.status.disabled, true);
  form.elements.title.value = "Proposta enviada pelo editor";
  form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  const deadline = Date.now() + 5000;
  while (!select("#toast").textContent.includes("Proposta enviada")) {
    assert.ok(Date.now() < deadline, select(".form-error").textContent);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(w.location.pathname.startsWith(scoped + "/"));
  assert.equal((await pupilState()).length, 2);
  assert.match(await (await tutorRequest("/tutoria", learner)).text(), /Proposta enviada pelo editor/);
} finally { browser.window.close(); }
await tutorRequest("/tutoria/vinculo/" + reopened.vinculo_id + "/encerrar", learner, {});
assert.equal((await scopedApi(owner, "/state")).status, 404);
assert.equal((await rpc("tools/list", undefined, "invalid")).status, 401);
const revoked = await fetch(oauth.revocation_endpoint, {
  method: "POST", body: new URLSearchParams({ client_id, token: refresh_token, token_type_hint: "refresh_token" }),
});
assert.equal(revoked.status, 200, await revoked.clone().text());
assert.equal((await rpc("tools/list")).status, 401);
console.log("OAuth PKCE, import, tutoring approval, role isolation and revocation passed.");
JS
