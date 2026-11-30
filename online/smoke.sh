#!/usr/bin/env bash
set -euo pipefail

npm run build
node online/stage-assets.mjs
state_dir=$(mktemp -d)
server_pid=
trap 'if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; fi; rm -r "$state_dir"' EXIT

wrangler=./node_modules/.bin/wrangler
config=online/wrangler.jsonc
port=16423
"$wrangler" d1 migrations apply DB --local --persist-to "$state_dir" --config "$config"
"$wrangler" dev --local --persist-to "$state_dir" --port "$port" --config "$config" \
  --var DEPLOY_SHA:local --var MASTER_LOGIN:owner@example.test \
  --var LOGIN_JWT_SECRET:local-smoke-secret-for-testing-only > "$state_dir/server.log" 2>&1 &
server_pid=$!
if ! curl -fsS --retry 15 --retry-connrefused --retry-delay 1 --max-time 5 \
  "http://127.0.0.1:$port/health" -o "$state_dir/health.json"; then
  cat "$state_dir/server.log"
  exit 1
fi
curl -fsS "http://127.0.0.1:$port/docs" -o "$state_dir/docs.html"
curl -fsS "http://127.0.0.1:$port/docs/gpt" -o "$state_dir/gpt.html"
grep -q 'href="/docs/gpt"' "$state_dir/docs.html"
grep -q '<h2>ChatGPT web</h2>' "$state_dir/gpt.html"

node --input-type=module - "$state_dir/health.json" <<'JS'
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "./online/worker.mjs";

assert.deepEqual(JSON.parse(readFileSync(process.argv[2], "utf8")), { sha: "local", d1: "ok" });
const request = new Request("https://example.test/health");
const reply = await worker.fetch(request, { DB: { prepare() { throw new Error("D1"); } } });
assert.equal(reply.status, 503);
assert.deepEqual(await reply.json(), { d1: "unavailable" });
assert.equal((await worker.fetch(new Request("https://example.test/missing"), {})).status, 404);
const origin = "https://recall-online.gmrodrigues.com";
const local = "http://127.0.0.1:16423";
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
JS
