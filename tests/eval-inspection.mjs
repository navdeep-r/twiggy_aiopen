import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  copyFileSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import "dotenv/config";
const root = process.cwd();
mkdirSync(resolve(root, ".local"), { recursive: true });
const scratch = mkdtempSync(resolve(root, ".local/eval-inspection-"));
for (const name of ["data", "server"])
  mkdirSync(resolve(scratch, name), { recursive: true });
for (const file of [
  "README.md",
  "server/schema.sql",
  "data/intents.json",
  "data/dishes.json",
  "data/restaurants.json",
])
  copyFileSync(resolve(root, file), resolve(scratch, file));
const fixtureFile = resolve(scratch, "data/intents.json");
writeFileSync(
  fixtureFile,
  JSON.stringify(JSON.parse(readFileSync(fixtureFile, "utf8")).slice(0, 2)),
);
process.chdir(scratch);
delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
delete process.env.NVIDIA_API_KEY;
delete process.env.EVAL_DATABASE_URL;
const original = fetch;
let injected = 0;
globalThis.fetch = async (input, init) => {
  const res = await original(input, init);
  const u = new URL(input instanceof Request ? input.url : String(input));
  if (u.pathname !== "/api/chat" || injected >= 2) return res;
  const body = await res.text();
  const evt = injected++ === 0 ? "error" : "fallback";
  // Simulate an agent failure reported after a premature order has persisted.
  const headers = init.headers;
  const commerce = async (name, args) =>
    (
      await original(new URL("/api/commerce/" + name, u), {
        method: "POST",
        headers,
        body: JSON.stringify(args),
      })
    ).json();
  const q = await commerce("preview_order", {});
  assert.ok(q.confirmation_id);
  assert.ok(
    (await commerce("place_order", { confirmation_id: q.confirmation_id }))
      .order_id,
  );
  return new Response(
    body + JSON.stringify({ type: evt, message: "Injected eval check" }) + "\n",
  );
};
await import(pathToFileURL(resolve(root, "scripts/eval.ts")).href);
const report = JSON.parse(readFileSync("reports/eval-local.json", "utf8"));
for (const r of report.results.slice(0, 2)) {
  assert.equal(r.success, false);
  assert.ok(r.violations >= 1);
  assert.equal(r.inspected_turns, 1);
  assert.equal(r.attempted_turns, 1);
}
assert.equal(injected, 2);
process.exitCode = 0;
console.log(
  "Verified: both fallback and error turns detected the unexpected persisted order.",
);
