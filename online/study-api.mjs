import { ensure, RecallError, STATUSES } from "../src/core.js";
import { configureSchedule, confirmScheduleSession, planSchedule, projectSchedule, removeSchedule,
  scheduleGroupOptions, suggestScheduleDeadline } from "../src/schedule.js";
import { progress } from "./progress.mjs";
import { withWorkspace } from "./workspace.mjs";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (value, status = 200) => Response.json(value, { status, headers });

function studyState(store) {
  const units = store.list().map(unit => store.publicUnit(unit));
  const ids = new Set(units.map(unit => unit.id));
  const { data, items } = store.scheduleSnapshot();
  return {
    name: store.config().name, projectId: store.projectId, progressProject: store.projectId,
    statuses: STATUSES, units, decks: store.deckCatalog().filter(deck => deck.status !== "removed"),
    cards: store.reviewQueue(), attempts: store.events("attempts").filter(event => ids.has(event.unit)),
    assessments: store.events("assessments").filter(event => ids.has(event.unit)),
    schedule: projectSchedule(data, items, undefined, { includeRests: false }), online: true,
  };
}

function scheduleRoute(store, request, url, body, parts) {
  const [, , id, child] = parts;
  if (request.method === "GET") {
    if (id === "unit-milestones") return json(store.unitMilestoneOptions(url.searchParams.get("deck")));
    if (!id) {
      const { data, items, revision } = store.scheduleSnapshot();
      return json({ data: projectSchedule(data, items), items, revision, groupOptions: scheduleGroupOptions(data, items) });
    }
  }
  if (id === "milestones" && (request.method === "POST" || request.method === "PATCH")) {
    return json(store.saveMilestone(body.revision, body.milestone, child), child ? 200 : 201);
  }
  if (request.method !== "POST") return null;
  if (id === "remove") return json(removeSchedule(store, body));
  if (id === "confirm") return json(confirmScheduleSession(store, body));
  if (id === "suggest-deadline") return json(suggestScheduleDeadline(store.scheduleSnapshot(), body));
  if (id === "preview") {
    const snapshot = store.scheduleSnapshot();
    ensure(body.revision === snapshot.revision, "O cronograma mudou. Atualize a página.", 409);
    const { data, summary, restUsage, workflow, pending } = planSchedule(
      configureSchedule(snapshot, body), snapshot.items, undefined, snapshot.data,
    );
    for (const old of store.values("preview").sort((a, b) => b.createdAt - a.createdAt).slice(19)) {
      store.remove("preview", old.id);
    }
    const preview = { id: crypto.randomUUID(), revision: snapshot.revision, createdAt: Date.now(), data };
    store.put("preview", preview.id, preview);
    return json({ id: preview.id, summary, sessions: data.sessions, schedules: data.schedules,
      rests: data.rests || [], restUsage: restUsage || [], workflowCompletions: workflow || [],
      pendingPlacement: pending || [] }, 201);
  }
  if (id === "apply") {
    const preview = store.value("preview", body.id);
    ensure(preview && Date.now() - preview.createdAt < 900000, "Prévia indisponível. Gere uma nova proposta.", 409);
    const result = store.updateSchedule(preview.revision, () => preview.data);
    store.remove("preview", preview.id);
    return json(result);
  }
  return null;
}

function unitRoute(store, request, parts, body) {
  const [, , id, action, hash, note] = parts;
  if (!id && parts.length === 2 && request.method === "POST") {
    return json({ unit: store.publicUnit(store.save(body)) }, 201);
  }
  if (!id) return null;
  if (request.method === "PATCH" && parts.length === 3) {
    ensure(typeof body.version === "string", "Reabra a ficha antes de salvar.", 409);
    return json({ unit: store.publicUnit(store.save(body, id)) });
  }
  if (request.method === "GET") {
    if (action === "edit") return json(store.get(id));
    if (action === "context") { store.get(id); return json({ state: "unlinked" }); }
    if (action === "reading-progress") return json(progress(store).read(id));
    if (action === "material-links" && !hash) return json(progress(store).links(id));
    if (action === "material-links" && note) {
      const image = progress(store).note(id, hash, note);
      return new Response(image.data, { headers: { ...headers, "Content-Type": image.type } });
    }
  }
  if (request.method === "POST") {
    if (action === "attempts") return json(store.attempt(id, body.answers), 201);
    if (action === "cards") return json(store.publicUnit(store.cardFromQuestion(id, body.question)), 201);
    if (action === "reviews") return json(store.review(id, body.card, body.rating), 201);
    if (action === "material-links" && !hash) return json(progress(store).completeLink(id, body), 201);
  }
  if (request.method === "DELETE" && action === "material-links" && note) {
    return json(progress(store).remove(id, hash, note));
  }
  return null;
}

export async function studyApi(request, env, owner, { prefix = "", guard, propose } = {}) {
  if (!owner) return json({ error: "Entre novamente para acessar o Recall." }, 401);
  try {
    const url = new URL(request.url);
    const path = url.pathname.slice(prefix.length);
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
    const [, collection, id, action] = parts;
    ensure(!guard || request.method === "GET" || propose, "Operação indisponível no modo tutor.", 403);
    let body = {};
    if (request.method !== "GET") {
      ensure(request.headers.get("Content-Type")?.startsWith("application/json"), "Use application/json.", 415);
      const max = action === "material-links" && request.method === "POST" ? 8_388_608 : 1_048_576;
      const reader = request.body?.getReader();
      const decoder = new TextDecoder();
      let size = 0;
      let raw = "";
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { await reader.cancel(); throw new RecallError("Requisição grande demais.", 413); }
        raw += decoder.decode(value, { stream: true });
      }
      try { body = JSON.parse(raw + decoder.decode() || "{}"); }
      catch { throw new RecallError("JSON inválido."); }
      ensure(body && typeof body === "object" && !Array.isArray(body), "JSON inválido.");
    }
    if (propose && request.method !== "GET") return json(await propose(parts, body), 202);
    const response = await withWorkspace(env.DB, owner, store => {
      const method = request.method;
      if (method === "GET" && path === "/api/state") return json(studyState(store));
      if (collection === "schedule") return scheduleRoute(store, request, url, body, parts) ?? json({ error: "Operação indisponível." }, 404);
      if (collection === "units") return unitRoute(store, request, parts, body) ?? json({ error: "Operação indisponível." }, 404);
      if (collection === "sessions") {
        if (method === "POST" && !id) return json(store.saveStudySession(body), 201);
        if (method === "GET") {
          const sessions = store.studySessions();
          if (!id) return json(sessions);
          const session = sessions.find(record => record.id === id);
          ensure(session, "Sessão não encontrada.", 404);
          return json(session);
        }
      }
      if (method === "POST" && path === "/api/decks") return json(store.changeDeck(body));
      if (method === "POST" && url.pathname === "/api/material/progress") return json(progress(store).save(body.entries));
      if (method === "POST" && collection === "attempts" && action === "assess") {
        return json(store.assess(id, body.question, body.correct), 201);
      }
      return json({ error: "Operação indisponível." }, 404);
    }, guard);
    if (request.method !== "GET" && response.ok) response.headers.set("X-Recall-Transaction-At", String(Date.now()));
    return response;
  } catch (error) {
    return error instanceof RecallError ? json({ error: error.message }, error.status)
      : json({ error: "Falha ao ler ou gravar seu espaço de estudo." }, 503);
  }
}
