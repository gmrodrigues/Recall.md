import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../online/worker.mjs";

test("email login, account approval, daily reminder and seven-day session", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../online/migrations/0002_login.sql", import.meta.url), "utf8"));
  const messages = [];
  const origin = "https://recall.example";
  const env = {
    MASTER_LOGIN: "owner@example.com",
    PUBLIC_ORIGIN: origin,
    LOGIN_JWT_SECRET: "test-only-secret-not-used-in-production",
    LOGIN_EMAIL_FROM: "recall@example.com",
    ASSETS: { async fetch() { return new Response(readFileSync(new URL("../web/index.html", import.meta.url))); } },
    EMAIL: { async send(message) { messages.push(message); } },
    DB: { prepare(sql) { return { bind(...args) {
      const statement = db.prepare(sql);
      return {
        async run() { return statement.run(...args); },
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
  db.close();
});
