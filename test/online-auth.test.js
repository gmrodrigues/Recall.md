import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import worker from "../online/worker.mjs";

test("email login, account approval, daily reminder and seven-day session", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../online/migrations/0002_login.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../online/migrations/0003_study_workspace.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../online/migrations/0004_oauth_continuations.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../online/migrations/0005_oauth_storage.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../online/migrations/0006_tutoring.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../online/migrations/0007_open_tutoring_invites.sql", import.meta.url), "utf8"));
  const messages = [];
  const origin = "https://recall.example";
  const env = {
    MASTER_LOGIN: "owner@example.com",
    PUBLIC_ORIGIN: origin,
    LOGIN_JWT_SECRET: "test-only-secret-not-used-in-production",
    LOGIN_EMAIL_FROM: "recall@example.com",
    ASSETS: { async fetch() { return new Response(readFileSync(new URL("../web/index.html", import.meta.url))); } },
    EMAIL: { async send(message) { messages.push(message); } },
    DB: {
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          db.exec("COMMIT");
          return results;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      },
      prepare(sql) { return { bind(...args) {
      const statement = db.prepare(sql);
      return {
        async run() { return { meta: { changes: statement.run(...args).changes } }; },
        async first() { return statement.get(...args) ?? null; },
        async all() { return { results: statement.all(...args) }; },
      };
    } }; } },
  };
  const request = (path, data, cookie, requestOrigin = origin) => worker.fetch(new Request(origin + path, {
    method: data ? "POST" : "GET",
    headers: { ...(data ? { Origin: requestOrigin } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
  }), env);
  const tokenFrom = message => new URL(message.text.split("\n").at(-1)).searchParams.get("token");

  const loginPage = await request("/login");
  assert.equal(loginPage.status, 200);
  assert.equal(loginPage.headers.get("Referrer-Policy"), "strict-origin");
  assert.equal((await request("/login", { email: "learner@example.com" }, null, "https://other.example")).status, 403);
  await request("/login", { email: "learner@example.com" });
  assert.equal(messages.length, 0);
  const scheduledTime = Date.parse("2026-11-30T12:00:00Z");
  await worker.scheduled({ scheduledTime }, env);
  await worker.scheduled({ scheduledTime }, env);
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /\/admin\/approvals/);

  await request("/login", { email: env.MASTER_LOGIN });
  const token = tokenFrom(messages[1]);
  assert.equal((await request(`/login/confirm?token=${token}`)).status, 200);
  const login = await request("/login/confirm", { token });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("Location"), "/");
  const setCookie = login.headers.get("Set-Cookie");
  assert.match(setCookie, /HttpOnly; SameSite=Lax; Max-Age=604800/);
  const masterCookie = setCookie.split(";")[0];
  const claims = JSON.parse(Buffer.from(masterCookie.split(".")[1], "base64url"));
  assert.equal(claims.exp - claims.iat, 604800);
  assert.equal((await request("/login/confirm", { token })).status, 400);
  assert.match(await (await request("/", null, masterCookie)).text(), /href="\/admin\/approvals"/);
  assert.equal((await request("/index.html")).status, 303);
  assert.equal((await request("/api/state")).status, 401);
  assert.match(await (await request("/admin/approvals", null, masterCookie)).text(), /learner@example.com/);
  assert.equal((await request("/admin/approvals", { email: "learner@example.com" }, masterCookie, "https://other.example")).status, 403);
  await request("/admin/approvals", { email: "learner@example.com" }, masterCookie);
  assert.equal(messages[2].to, "learner@example.com");
  const learner = await request("/login/confirm", { token: tokenFrom(messages[2]) });
  const learnerCookie = learner.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await request("/admin/approvals", null, learnerCookie)).status, 403);
  const learnerHome = await (await request("/", null, learnerCookie)).text();
  assert.match(learnerHome, /Quadro de estudos/);
  assert.doesNotMatch(learnerHome, /\/admin\/approvals|owner@example.com/);
  assert.deepEqual((await (await request("/api/state", null, learnerCookie)).json()).units, []);
  await worker.scheduled({ scheduledTime: scheduledTime + 86400000 }, env);
  assert.equal(messages.length, 3);
  const api = (path, method, cookie, payload) => worker.fetch(new Request(origin + path, {
    method,
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env);
  const unitResponse = await api("/api/units", "POST", learnerCookie, {
    title: "Ficha da conta", deck: "Estudo", description: "Material",
    cards: [{ front: "Pergunta", back: "Resposta" }],
    questions: [{ type: "text", prompt: "Explique", answer: "Referência" }],
  });
  assert.equal(unitResponse.status, 201, await unitResponse.clone().text());
  const { unit } = await unitResponse.json();
  const { units, cards } = await (await api("/api/state", "GET", learnerCookie)).json();
  assert.equal(units[0].title, "Ficha da conta");
  assert.equal(units[0].questions[0].answer, undefined);
  assert.equal(cards[0].front, "Pergunta");
  assert.equal((await api(`/api/units/${unit.id}/edit`, "GET", masterCookie)).status, 404);
  assert.equal((await api(`/api/units/${unit.id}`, "PATCH", masterCookie, { version: unit.version, title: "Outro" })).status, 404);
  assert.deepEqual((await (await api("/api/state", "GET", masterCookie)).json()).units, []);
  assert.equal((await api(`/api/units/${unit.id}/reviews`, "POST", learnerCookie, { card: cards[0].id, rating: "good" })).status, 201);
  assert.equal((await api(`/api/units/${unit.id}/attempts`, "POST", learnerCookie, {
    answers: { [unit.questions[0].id]: "Minha resposta" },
  })).status, 201);
  assert.equal((await api("/api/material/progress", "POST", learnerCookie, {
    entries: [{ unit: unit.id, lastPage: "material", visited: ["material"], changedAt: Date.now() }],
  })).status, 200);
  assert.equal((await (await api(`/api/units/${unit.id}/reading-progress`, "GET", learnerCookie)).json()).lastPage, "material");
  const schedule = await (await api("/api/schedule", "GET", learnerCookie)).json();
  assert.equal((await api("/api/schedule/milestones", "POST", learnerCookie, {
    revision: schedule.revision, milestone: { name: "Capítulo 1", units: [unit.id] },
  })).status, 201);
  assert.equal((await (await api("/api/state", "GET", learnerCookie)).json()).schedule.milestones[0].name, "Capítulo 1");
  const legacyInvite = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO tutorships VALUES (?, ?, ?, 'pending', ?, ?)").run(
    randomUUID(), env.MASTER_LOGIN, "learner@example.com",
    createHash("sha256").update(legacyInvite).digest("base64url"), Math.floor(Date.now() / 1000) + 300,
  );
  const invitationPath = "/tutoria/convite/" + legacyInvite;
  assert.equal((await request(invitationPath, {}, masterCookie)).status, 404);
  assert.equal((await request(invitationPath, {}, learnerCookie)).status, 303);
  db.close();
});
