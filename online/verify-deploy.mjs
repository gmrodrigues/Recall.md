import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const configPath = "online/wrangler.deploy.json";
const config = JSON.parse(readFileSync(configPath, "utf8"));
const databaseId = config.d1_databases.find(binding => binding.binding === "DB").database_id;

function wranglerJson(...args) {
  const json = execFileSync("npx", ["--no-install", "wrangler", ...args, "--config", configPath, "--json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 30000,
  });
  return JSON.parse(json);
}

const deployment = wranglerJson("deployments", "status");
const [active] = deployment.versions;
if (deployment.versions.length !== 1 || active.percentage !== 100) {
  throw new Error("No single Worker version is serving all traffic.");
}

const version = wranglerJson("versions", "view", active.version_id);
const bindings = version.resources.bindings;
if (bindings.find(binding => binding.name === "DEPLOY_SHA")?.text !== config.vars.DEPLOY_SHA) {
  throw new Error("The active Worker version does not match the expected commit.");
}
if (bindings.find(binding => binding.name === "DB" && binding.type === "d1")?.database_id !== databaseId) {
  throw new Error("The active Worker version is bound to a different D1 database.");
}

const [probe] = wranglerJson("d1", "execute", "DB", "--remote", "--command",
  "SELECT 1 AS ok FROM deployment_probe WHERE id = 1");
if (!probe?.success || probe.results[0]?.ok !== 1) {
  throw new Error("The D1 deployment probe did not return its expected row.");
}

console.log(`Worker ${config.name} version ${active.version_id} serves commit ${config.vars.DEPLOY_SHA}. D1 query passed.`);
