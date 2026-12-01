import { isInterfaceRoute, recallInterface } from "./interface.mjs";
import { z } from "zod";
import { ensure, RecallError, STATUSES } from "../src/core.js";
import { materialPages, materialPageLinks } from "../src/material.js";
import { approvedAccount, base64url, digest, escape, page, redirect } from "./auth.mjs";
import { moduleFields } from "./mcp-import.mjs";
import { progress } from "./progress.mjs";
import { withWorkspace } from "./workspace.mjs";

const home = "/tutoria";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ticketPattern = /^[\w-]{43}$/;
const kind = "tutor-proposal";
const now = () => Math.floor(Date.now() / 1000);
const nav = '<p><a href="/">Recall</a> / <a href="/tutoria">Tutoria</a></p>';
const screen = (title, content, status, wide = false) => page(title, nav + content, status, { wide });
const field = (form, name) => String(form.get(name) ?? "");
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const button = (action, label, fields = "") => `<form method="post" action="${action}">${fields}<button>${label}</button></form>`;
const linkToPupil = id => `${home}/pupilo/${id}`;
const linkToProposal = id => `${home}/proposta/${id}`;

export const isTutoringRoute = path => path === home || path.startsWith(home + "/");
export const tutoringContent = z.object({
  ...moduleFields,
  title: moduleFields.title.optional(),
  material: moduleFields.material.unwrap().element.extend({ id: z.string().max(120).optional() }).array().max(100).optional(),
  cards: moduleFields.cards.unwrap().element.extend({ id: z.string().max(120).optional() }).array().max(100).optional(),
  questions: z.array(z.discriminatedUnion("type", moduleFields.questions.unwrap().element.options.map(schema =>
    schema.extend({ id: z.string().max(120).optional() })))).max(100).optional(),
  deck: z.string().trim().min(1).max(120).optional(),
}).strict();

async function activeRelationship(env, tutor, id) {
  const row = await env.DB.prepare("SELECT * FROM tutorships WHERE id = ? AND tutor = ? AND state = 'active'")
    .bind(id, tutor).first();
  ensure(row && await approvedAccount(row.pupil, env), "Pupilo indisponível.", 404);
  return row;
}

export async function tutoringPupils(env, tutor, limit, offset) {
  const { results } = await env.DB.prepare(`SELECT id, pupil FROM tutorships
    WHERE tutor = ? AND state = 'active' ORDER BY pupil LIMIT ? OFFSET ?`).bind(tutor, limit + 1, offset).all();
  const items = [];
  for (const row of results.slice(0, limit)) {
    if (await approvedAccount(row.pupil, env)) items.push({ vinculo_id: row.id, pupilo: row.pupil });
  }
  return { items, nextOffset: results.length > limit ? offset + limit : null };
}

function pupilProgress(store) {
  const reading = progress(store);
  const attempts = store.events("attempts");
  const reviews = store.events("reviews");
  return {
    sessoes: store.studySessions().length,
    fichas: store.list().sort((left, right) => left.id.localeCompare(right.id, "pt-BR", { numeric: true })).map(unit => {
      const pages = materialPages(unit);
      return {
        id: unit.id, titulo: unit.title, plano: unit.deck, status: unit.status, versao: unit.version,
        paginas: pages.length, paginasVistas: reading.read(unit.id)?.visited.length ?? 0,
        links: pages.reduce((count, p) => count + materialPageLinks(unit, p.id).length, 0),
        linksConcluidos: reading.links(unit.id).filter(item => item.completedAt).length,
        tentativas: attempts.filter(event => event.unit === unit.id).length,
        revisoes: reviews.filter(event => event.unit === unit.id).length,
      };
    }),
  };
}

export async function tutoringProgress(env, tutor, id, limit, offset) {
  const { pupil } = await activeRelationship(env, tutor, id);
  return withWorkspace(env.DB, pupil, store => {
    const data = pupilProgress(store);
    return {
      ...data, fichas: data.fichas.slice(offset, offset + limit),
      nextOffset: offset + limit < data.fichas.length ? offset + limit : null,
    };
  }, { tutor, relationshipId: id });
}

function contentChanges(store, { unitId, version, patch }) {
  if (!unitId) return patch;
  const unit = store.get(unitId);
  const changes = { ...patch, version };
  for (const key of ["cards", "questions"]) {
    if (!patch[key]) continue;
    const existing = new Map(unit[key].map(item => [item.id, item]));
    changes[key] = patch[key].map(item => ({ ...existing.get(item.id), ...item }));
  }
  return changes;
}

export async function proposeTutoringContent(env, tutor, id, { proposalId, unitId, version, content }) {
  const row = await activeRelationship(env, tutor, id);
  const parsed = tutoringContent.safeParse(content);
  ensure(parsed.success && Object.keys(parsed.data).length > 0, "Informe conteúdo válido para a proposta.");
  const patch = parsed.data;
  ensure(unitId ? version && patch.deck === undefined && patch.milestoneId === undefined : patch.title,
    "Para editar, informe a versão da ficha e mantenha o plano e o capítulo. Para criar, informe o título.");
  ensure(uuid.test(proposalId), "ID da proposta inválido.");
  const draft = { id: proposalId, relationshipId: row.id, tutor, unitId, version, patch };
  return withWorkspace(env.DB, row.pupil, store => {
    const existing = store.value(kind, proposalId);
    if (existing) {
      const { state, ...record } = existing;
      ensure(JSON.stringify(record) === JSON.stringify(draft), "Esse ID já identifica outra proposta.", 409);
      return existing;
    }
    store.previewUnit(() => store.save(contentChanges(store, draft), unitId));
    const proposal = { ...draft, state: "pending" };
    store.put(kind, proposalId, proposal);
    return proposal;
  }, { tutor, relationshipId: row.id });
}

async function invite(env, viewer, role) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const time = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tutoring_invites WHERE expires_at <= ?").bind(time),
    env.DB.prepare(`INSERT INTO tutoring_invites (id, creator, recipient_role, token_digest, expires_at)
      VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), viewer, role, await digest(token), time + 7 * 86400),
  ]);
  const url = env.PUBLIC_ORIGIN + home + "/convite/" + token;
  return screen("Convite de tutoria", `<p>Compartilhe este link com quem você quer convidar para ser seu
    ${role === "tutor" ? "tutor" : "pupilo"}. O link expira em sete dias e pode ser aceito uma vez.</p>
    <input type="url" aria-label="Link do convite" size="60" readonly value="${escape(url)}">`);
}

async function acceptLegacyInvite(env, viewer, hash, form) {
  const guard = "token_digest = ? AND pupil = ? AND expires_at > ? AND state = 'pending'";
  const args = [hash, viewer, now()];
  const row = await env.DB.prepare(`SELECT tutor FROM tutorships WHERE ${guard}`).bind(...args).first();
  ensure(row && await approvedAccount(row.tutor, env), "Convite inválido, já usado ou expirado.", 404);
  if (!form) return inviteConfirmation(row.tutor, false);
  const accepted = await env.DB.prepare(`UPDATE tutorships SET state = 'active', token_digest = NULL
    WHERE ${guard} RETURNING id`).bind(...args).first();
  ensure(accepted, "Convite inválido, já usado ou expirado.", 404);
  return redirect(home);
}

function inviteConfirmation(email, asTutor) {
  const creator = escape(email);
  return screen(asTutor ? "Aceitar ser tutor" : "Aceitar tutor",
    `<p>${asTutor ? `Aceitar ser tutor de ${creator}?` : `Aceitar ${creator} como tutor?`}</p>
    <p>${asTutor ? "Você poderá acompanhar o progresso do pupilo e propor conteúdo para aprovação."
      : "Seu tutor poderá acompanhar seu progresso e propor conteúdo para você aprovar."}</p>
    <form method="post"><button>Aceitar convite</button></form>`);
}

async function acceptInvite(env, viewer, token, form) {
  const hash = await digest(token);
  const unavailable = "Convite inválido, já usado ou expirado.";
  const row = await env.DB.prepare(`SELECT id, creator, recipient_role FROM tutoring_invites
    WHERE token_digest = ? AND expires_at > ? AND creator <> ?`).bind(hash, now(), viewer).first();
  if (!row) return acceptLegacyInvite(env, viewer, hash, form);
  ensure(await approvedAccount(row.creator, env), unavailable, 404);
  const asTutor = row.recipient_role === "tutor";
  const [tutor, pupil] = asTutor ? [viewer, row.creator] : [row.creator, viewer];
  if (form) {
    const [accepted] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO tutorships (id, tutor, pupil, state, expires_at)
        SELECT id, ?, ?, 'active', 0 FROM tutoring_invites WHERE token_digest = ? AND expires_at > ?
        ON CONFLICT(tutor, pupil) DO UPDATE SET id = excluded.id, state = 'active',
          token_digest = NULL, expires_at = 0 WHERE tutorships.state <> 'active'`)
        .bind(tutor, pupil, hash, now()),
      env.DB.prepare(`DELETE FROM tutoring_invites WHERE token_digest = ? AND
        EXISTS (SELECT 1 FROM tutorships WHERE id = ? AND tutor = ? AND pupil = ? AND state = 'active')`)
        .bind(hash, row.id, tutor, pupil),
    ]);
    ensure(accepted.meta.changes === 1, "Convite indisponível ou tutoria já ativa entre essas contas.", 409);
    return redirect(home);
  }
  return inviteConfirmation(row.creator, asTutor);
}

async function dashboard(env, viewer) {
  const { results: rows } = await env.DB.prepare(`SELECT id, tutor, pupil, state FROM tutorships
    WHERE (tutor = ? OR pupil = ?) AND state <> 'ended' ORDER BY tutor, pupil`).bind(viewer, viewer).all();
  const proposals = await withWorkspace(env.DB, viewer, store => store.values(kind).filter(p => p.state === "pending"));
  const list = items => items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join("")}</ul>` : "<p>Nenhum.</p>";
  const end = row => button(`${home}/vinculo/${row.id}/encerrar`, "Encerrar tutoria");
  return screen("Tutoria", `<h2>Meus tutores</h2>${list(rows.filter(row => row.pupil === viewer && row.state === "active")
    .map(row => escape(row.tutor) + end(row)))}
    ${button(home + "/pedir", "Gerar convite para um tutor")}
    <h2>Meus pupilos</h2>${list(rows.filter(row => row.tutor === viewer && row.state === "active")
    .map(row => `<a href="${linkToPupil(row.id)}">${escape(row.pupil)}</a> · <a href="${linkToPupil(row.id)}/quadro">Abrir espaço do pupilo</a>` + end(row)))}
    ${button(home + "/convidar", "Gerar convite para um pupilo")}
    <h2>Propostas para meu estudo</h2>${list(proposals.map(p =>
    `<a href="${linkToProposal(p.id)}">${escape(p.patch.title ?? p.unitId)} · ${escape(p.tutor)}</a>`))}`);
}

function editor(row, unit) {
  const editable = unit ? {
    sources: unit.sources, material: unit.material, questions: unit.questions, cards: unit.cards,
  } : {};
  return `<h2>${unit ? "Propor edição" : "Propor nova ficha"}</h2>
  <form method="post" action="${linkToPupil(row.id)}">
  ${hidden("proposal", crypto.randomUUID())}${unit ? hidden("unit", unit.id) + hidden("version", unit.version) : ""}
  <p><label>Título <input name="title" required maxlength="200" value="${escape(unit?.title ?? "")}"></label></p>
  ${unit ? "" : '<p><label>Plano de estudo <input name="deck" maxlength="120" placeholder="Geral"></label></p>'}
  <p><label>Descrição<br><textarea name="description" rows="5" cols="45" maxlength="100000">${escape(unit?.description ?? "")}</textarea></label></p>
  <details><summary>Páginas, fontes, questões e cartões</summary><label>Conteúdo em JSON<br>
  <textarea name="structured" rows="12" cols="45" maxlength="1000000">${escape(JSON.stringify(editable, null, 2))}</textarea></label></details>
  <button>Enviar para aprovação</button></form>`;
}

async function pupilPage(env, tutor, id, url, form) {
  if (form) {
    let structured;
    try { structured = JSON.parse(field(form, "structured") || "{}"); }
    catch { throw new RecallError("Conteúdo estruturado inválido."); }
    ensure(structured && typeof structured === "object" && !Array.isArray(structured), "Conteúdo estruturado inválido.");
    const deck = field(form, "deck").trim();
    await proposeTutoringContent(env, tutor, id, {
      proposalId: field(form, "proposal"), unitId: field(form, "unit") || null, version: field(form, "version") || null,
      content: { ...structured, title: field(form, "title"), description: field(form, "description"), ...(deck ? { deck } : {}) },
    });
    return redirect(linkToPupil(id) + "?enviada=1");
  }
  const row = await activeRelationship(env, tutor, id);
  return withWorkspace(env.DB, row.pupil, store => {
    const { sessoes, fichas } = pupilProgress(store);
    const unitId = url.searchParams.get("ficha");
    const unit = unitId ? store.get(unitId) : null;
    const edit = unit || url.searchParams.has("nova");
    const proposals = store.values(kind).filter(p => p.relationshipId === id);
    const states = { pending: "Aguardando aprovação", approved: "Aprovada", rejected: "Recusada" };
    return screen("Progresso do pupilo", `<p>${escape(row.pupil)} · ${sessoes} sessões de estudo</p><p><a href="${linkToPupil(id)}/quadro">Abrir espaço do pupilo</a></p>
      ${url.searchParams.has("enviada") ? '<p role="status">Proposta enviada para aprovação do pupilo.</p>' : ""}
      ${edit ? editor(row, unit) : `<p><a href="?nova=1">Propor nova ficha</a></p>`}
      <div class="tutoring-board" aria-label="Quadro de estudos do pupilo">${STATUSES.map(status => `<section><h2>${escape(status)}</h2><ul>${fichas.filter(f => f.status === status).map(f =>
      `<li><a href="?ficha=${encodeURIComponent(f.id)}">${escape(f.titulo)}</a> · ${escape(f.plano)}<br>
      ${f.paginasVistas}/${f.paginas} páginas vistas · ${f.linksConcluidos}/${f.links} links concluídos ·
      ${f.tentativas} tentativas · ${f.revisoes} revisões</li>`).join("")}</ul></section>`).join("")}</div>
      <h2>Propostas enviadas</h2><ul>${proposals.map(p => `<li>${escape(p.patch.title ?? p.unitId)} · ${states[p.state]}</li>`).join("")}</ul>`, 200, true);
  }, { tutor, relationshipId: id });
}

async function reviewProposal(env, viewer, id, form) {
  const proposal = await withWorkspace(env.DB, viewer, store => store.value(kind, id));
  ensure(proposal, "Proposta indisponível.", 404);
  const decision = form ? field(form, "decision") : "";
  if (form) {
    ensure(["approve", "reject"].includes(decision), "Decisão inválida.");
    if (decision === "approve") await activeRelationship(env, proposal.tutor, proposal.relationshipId);
    await withWorkspace(env.DB, viewer, store => {
      const current = store.value(kind, id);
      ensure(current?.state === "pending", "A proposta já foi decidida.", 409);
      if (decision === "approve") store.save(contentChanges(store, current), current.unitId);
      store.put(kind, id, { ...current, state: decision === "approve" ? "approved" : "rejected" });
    }, decision === "approve" ? { tutor: proposal.tutor, relationshipId: proposal.relationshipId } : undefined);
    return redirect(home);
  }
  return screen("Proposta de conteúdo", `<p>Enviada por ${escape(proposal.tutor)} ·
    ${proposal.unitId ? "Edição de " + escape(proposal.unitId) : "Nova ficha"}</p>
    <pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(JSON.stringify(proposal.patch, null, 2))}</pre>
    ${proposal.state === "pending" ? '<form method="post"><button name="decision" value="approve">Aprovar</button> <button name="decision" value="reject">Recusar</button></form>' : "<p>Proposta já decidida.</p>"}`);
}

export async function tutoringRoutes(request, env, viewer) {
  const url = new URL(request.url);
  const [, , section, parameter, action, extra] = url.pathname.split("/");
  const invitation = section === "convite" && ticketPattern.test(parameter ?? "") && !action;
  if (!viewer || !await approvedAccount(viewer, env)) return redirect(invitation ? "/login?tutor=" + parameter : "/login");
  try {
    if (section === "pupilo" && uuid.test(parameter ?? "") && action) {
      const prefix = linkToPupil(parameter);
      if (isInterfaceRoute(url.pathname.slice(prefix.length))) {
        const row = await activeRelationship(env, viewer, parameter);
        const propose = async (parts, body) => {
          const [, collection, id, child] = parts;
          const method = request.method;
          const fromQuestion = id && child === "cards" && parts.length === 4 && method === "POST";
          ensure(collection === "units" && (fromQuestion || (!child && (id ? method === "PATCH" : method === "POST"))),
            "Apenas alterações de conteúdo podem ser propostas no modo tutor.", 403);
          ensure(!Object.hasOwn(body, "status") && !Object.hasOwn(body, "file"),
            "O tutor pode propor conteúdo da ficha. A coluna e o arquivo são definidos pelo pupilo.", 403);
          let { version, ...content } = body;
          if (fromQuestion) {
            ({ version, content } = await withWorkspace(env.DB, row.pupil, store => {
              const unit = store.get(id);
              const preview = store.previewUnit(() => store.cardFromQuestion(id, body.question));
              return { version: unit.version, content: { cards: preview.cards } };
            }, { tutor: viewer, relationshipId: parameter }));
          }
          const proposal = await proposeTutoringContent(env, viewer, parameter, {
            proposalId: crypto.randomUUID(), unitId: id ?? null, version: version ?? null, content,
          });
          return { proposalId: proposal.id, warning: "Proposta enviada ao pupilo para aprovação." };
        };
        return await recallInterface(request, env, viewer, false, {
          prefix, pupil: { id: row.id, email: row.pupil }, propose,
        });
      }
    }
    ensure(!extra && ["GET", "POST"].includes(request.method), "Operação indisponível.", 405);
    let form = null;
    if (request.method === "POST") {
      ensure(Number(request.headers.get("Content-Length")) <= 4_000_000, "Formulário grande demais.", 413);
      try { form = await request.formData(); }
      catch { throw new RecallError("Formulário inválido."); }
    }
    if (url.pathname === home && !form) return await dashboard(env, viewer);
    if (form && !parameter && ["pedir", "convidar"].includes(section)) {
      return await invite(env, viewer, section === "pedir" ? "tutor" : "pupil");
    }
    if (invitation) return await acceptInvite(env, viewer, parameter, form);
    if (uuid.test(parameter ?? "")) {
      if (!action && section === "pupilo") return await pupilPage(env, viewer, parameter, url, form);
      if (!action && section === "proposta") return await reviewProposal(env, viewer, parameter, form);
      if (form && section === "vinculo" && action === "encerrar") {
        const row = await env.DB.prepare(`UPDATE tutorships SET state = 'ended', token_digest = NULL
          WHERE id = ? AND state = 'active' AND (tutor = ? OR pupil = ?) RETURNING id`)
          .bind(parameter, viewer, viewer).first();
        ensure(row, "Tutoria indisponível.", 404);
        return redirect(home);
      }
    }
    return screen("Página indisponível", "", 404);
  } catch (error) {
    if (!(error instanceof RecallError)) throw error;
    if (section === "pupilo" && action === "api") return Response.json({ error: error.message }, {
      status: error.status, headers: { "Cache-Control": "no-store" },
    });
    return screen("Não foi possível concluir", `<p>${escape(error.message)}</p>`, error.status);
  }
}
