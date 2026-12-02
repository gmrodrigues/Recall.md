import { readFileSync, writeFileSync } from "node:fs";

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const environments = read("environments.json");
const domain = process.argv[2];
const { RECALL_D1_DATABASE_ID: databaseId, MASTER_LOGIN: masterLogin, GITHUB_SHA: sha } = process.env;
if (!Object.hasOwn(environments, domain)) throw new Error("Unknown Recall Online domain.");
if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(databaseId || "")
  || databaseId === "00000000-0000-0000-0000-000000000000") throw new Error("Invalid RECALL_D1_DATABASE_ID.");
if (!masterLogin?.trim()) throw new Error("Missing MASTER_LOGIN.");
if (!/^[\da-f]{40}$/i.test(sha || "")) throw new Error("Missing or invalid GITHUB_SHA.");

const { worker, database, sender } = environments[domain];
const config = read("wrangler.jsonc");
config.name = worker;
config.routes = [{ pattern: domain, custom_domain: true }];
Object.assign(config.d1_databases[0], { database_id: databaseId, database_name: database });
config.vars = { ...config.vars, PUBLIC_ORIGIN: "https://" + domain, LOGIN_EMAIL_FROM: sender,
  MASTER_LOGIN: masterLogin, DEPLOY_SHA: sha };
config.send_email[0].allowed_sender_addresses = [sender];
writeFileSync(new URL("wrangler.deploy.json", import.meta.url), JSON.stringify(config), { mode: 0o600 });
