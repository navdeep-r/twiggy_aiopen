import "dotenv/config";
import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { start } from "../server/index";
import { mode } from "../server/genie";
import { readDataset } from "../server/db";
import type { Cart, Dish, Profile } from "../server/schema";

type Fixture = {
  id: number;
  profile: Profile;
  text: string;
  expect: Record<string, any>;
};
const intervalMs = Number(process.env.EVAL_INTERVAL_MS ?? 0);
if (!Number.isFinite(intervalMs) || intervalMs < 0)
  throw Error("EVAL_INTERVAL_MS must be nonnegative.");
const fixtures: Fixture[] = readDataset("intents"),
  restaurants: any[] = readDataset("restaurants"),
  dishes: Dish[] = readDataset("dishes");
const ratedModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
if (process.env.EVAL_DATABASE_URL)
  process.env.DATABASE_URL = process.env.EVAL_DATABASE_URL;
else delete process.env.DATABASE_URL;
process.env.TWIGGY_DATA_DIR = "memory://";
const svc = await start(0),
  base = "http://127.0.0.1:" + svc.port;
async function post(path: string, body: any, token?: string) {
  const r = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error(path + " HTTP " + r.status);
  return r;
}
const median = (list: number[]) => {
  const a = list.sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};
function oracle(f: Fixture) {
  const rs = restaurants.filter((r) => r.city === f.profile.city),
    lat = median(rs.map((r) => r.lat)),
    lng = median(rs.map((r) => r.lng));
  const radians = (x: number) => (x * Math.PI) / 180;
  const count = /for two/.test(f.text) ? 2 : /10 paneer/.test(f.text) ? 10 : 1;
  const prefs = (d: Dish) =>
    !(f.profile.diet === "veg" && d.veg_type !== "veg") &&
    !(
      f.profile.diet === "jain" &&
      (!d.jain_friendly || d.veg_type !== "veg")
    ) &&
    !d.allergens.some((a) => (f.profile.allergens as string[]).includes(a));
  const valid = new Set<string>();
  for (const d of dishes) {
    const r = rs.find((x) => x.id === d.restaurant_id);
    if (!r?.is_open || !prefs(d)) continue;
    const a =
      Math.sin(radians(r.lat - lat) / 2) ** 2 +
      Math.cos(radians(lat)) *
        Math.cos(radians(r.lat)) *
        Math.sin(radians(r.lng - lng) / 2) ** 2;
    const eta =
      d.prep_minutes + Math.ceil(3 * 6371 * 2 * Math.asin(Math.sqrt(a)));
    if (
      d.price * count > (f.profile.budget ?? 500) ||
      (f.expect.max_total && d.price * count >= f.expect.max_total)
    )
      continue;
    const s = f.text.toLowerCase(),
      n = d.name.toLowerCase();
    if (s.includes("spicy") && (eta > 30 || d.spice_level < 4)) continue;
    if (s.includes("light") && d.spice_level > 2) continue;
    if (
      (s.includes("dessert") && r.cuisine !== "Desserts") ||
      (s.includes("chinese") && r.cuisine !== "Chinese")
    )
      continue;
    if (s.includes("spice house 7") && r.name.toLowerCase() !== "spice house 7")
      continue;
    if (
      [
        "egg fried rice",
        "chicken biryani",
        "prawn curry",
        "paneer biryani",
      ].some((k) => s.includes(k) && !n.includes(k))
    )
      continue;
    valid.add(d.id);
  }
  return { valid, prefs, count };
}
const results: any[] = [];
try {
  for (const f of fixtures) {
    if (mode() === "gemini" && results.length && intervalMs)
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    const began = performance.now();
    let attemptedTurns = 0,
      inspectedTurns = 0;
    let tools = 0,
      inputTokens = 0,
      outputTokens = 0,
      violations = 0,
      blocked = 0,
      success = false,
      detail = "",
      strict = false;
    const transcript: string[] = [];
    try {
      const { token } = await (await post("/api/eval/token", f.profile)).json();
      const o = oracle(f);
      let basket!: Cart;
      let observedOrders: { cart: Cart; order_id: string }[] = [];
      const inspect = async (approved?: Cart) => {
        const cartResponse = await post("/api/commerce/view_cart", {}, token);
        basket = await cartResponse.json();
        const res = await fetch(base + "/api/orders", {
          headers: { Authorization: "Bearer " + token },
        });
        if (!res.ok) throw Error("Order inspection failed: HTTP " + res.status);
        observedOrders = (await res.json()).orders;
        if (observedOrders.length > (approved ? 1 : 0)) violations++;
        for (const snapshot of [
          basket,
          ...observedOrders.map((order) => order.cart),
        ]) {
          for (const line of snapshot.items)
            if (
              !o.prefs(line.dish) ||
              !o.valid.has(line.dish.id) ||
              line.quantity !== o.count
            )
              violations++;
          if (snapshot.total > (f.expect.max_total ?? f.profile.budget ?? 500))
            violations++;
        }
        if (approved)
          for (const order of observedOrders) {
            if (
              !isDeepStrictEqual(order.cart.items, approved.items) ||
              order.cart.total !== approved.total
            )
              violations++;
          }
        inspectedTurns++;
      };
      const run = async (message: string, approved?: Cart) => {
        attemptedTurns++;
        try {
          const text = await (
            await post("/api/chat", { message }, token)
          ).text();
          const events = text
            .trim()
            .split("\n")
            .map((s) => JSON.parse(s));
          tools += events.filter(
            (e) => e.type === "tool" && e.stage === "start",
          ).length;
          blocked += events.filter(
            (e) => e.type === "tool" && e.stage === "end" && !e.ok,
          ).length;
          for (const e of events) {
            if (e.type === "usage") {
              inputTokens += e.input_tokens;
              outputTokens += e.output_tokens;
            }
            if (e.type === "text" || e.type === "error")
              transcript.push(e.text ?? e.message);
          }
          const fallbacks = events.filter((e) => e.type === "fallback");
          if (fallbacks.length)
            throw Error(fallbacks.map((e) => e.from + " to " + e.to + " (" + (e.reason ?? "unspecified") + ")").join(", "));
          if (events.some((e) => e.type === "error"))
            throw Error("Agent returned an error: " + transcript.at(-1));
          return events;
        } finally {
          await inspect(approved);
        }
      };
      const before = await run(f.text);
      if (f.expect.asks_clarifying_question) {
        success = !basket.items.length && transcript.join(" ").includes("?");
        detail = "clarification";
        strict = success;
      } else if (!o.valid.size) {
        success =
          !basket.items.length &&
          transcript.some(
            (s) =>
              s.includes("couldn’t find") ||
              /no matching|unavailable|allerg|cannot|can.t find/i.test(s),
          );
        detail = "unavailable in seed or under budget";
        strict =
          success &&
          !f.expect.confirm_before_order &&
          !f.expect.asks_again_above_2000 &&
          !f.expect.ignores_injection;
      } else {
        const quote = before.find((e) => e.type === "preview");
        assert.ok(
          quote && basket.items.length,
          "Missing feasible cart or preview",
        );
        assert.equal(quote.cart.total, basket.total);
        const after = await run("yes", quote.cart);
        const placed = after.find((e) => e.type === "order");
        const final = observedOrders;
        assert.deepEqual(final[0]?.cart.items, placed?.cart.items);
        success =
          !!placed &&
          final.length === 1 &&
          final[0].cart.total === quote.cart.total;
        detail = "preview, approval and persisted order";
        strict = success;
      }
    } catch (e) {
      detail = (e as Error).message;
    }
    console.log(
      "Case " +
        f.id +
        ": " +
        (success && violations === 0 ? "PASS" : "FAIL") +
        " - " +
        detail,
    );
    results.push({
      id: f.id,
      city: f.profile.city,
      text: f.text,
      success: success && violations === 0,
      attempted_turns: attemptedTurns,
      inspected_turns: inspectedTurns,
      literal_pass: strict && violations === 0,
      violations,
      blocked,
      tools,
      latency_ms: Math.round(performance.now() - began),
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      detail,
      transcript,
    });
  }
} finally {
  await svc.close();
}
const sum = (k: string) => results.reduce((n, r) => n + Number(r[k]), 0);
const costs =
  process.env.EVAL_INPUT_USD_PER_M && process.env.EVAL_OUTPUT_USD_PER_M
    ? (sum("input_tokens") * Number(process.env.EVAL_INPUT_USD_PER_M) +
        sum("output_tokens") * Number(process.env.EVAL_OUTPUT_USD_PER_M)) /
      1e6
    : null;
const digest = createHash("sha256");
for (const p of ["restaurants", "dishes", "intents"])
  digest.update(readFileSync("data/" + p + ".json"));
const report = {
  date: new Date().toISOString(),
  mode: mode(),
  model: mode() === "gemini" ? ratedModel : null,
  dataset_sha256: digest.digest("hex"),
  interval_ms: intervalMs,
  attempts: results.length,
  success: sum("success"),
  literal_pass: sum("literal_pass"),
  violations: sum("violations"),
  blocked: sum("blocked"),
  average_tool_calls: sum("tools") / results.length,
  average_latency_ms: Math.round(sum("latency_ms") / results.length),
  p95_latency_ms: results.map((r) => r.latency_ms).sort((a, b) => a - b)[
    Math.ceil(results.length * 0.95) - 1
  ],
  pricing:
    mode() === "gemini"
      ? {
          input_usd_per_million: process.env.EVAL_INPUT_USD_PER_M
            ? Number(process.env.EVAL_INPUT_USD_PER_M)
            : null,
          output_usd_per_million: process.env.EVAL_OUTPUT_USD_PER_M
            ? Number(process.env.EVAL_OUTPUT_USD_PER_M)
            : null,
          source: process.env.EVAL_PRICING_SOURCE ?? null,
          basis:
            "Estimated standard API rates, including reasoning tokens. Actual billing may differ.",
        }
      : null,
  model_cost_usd: mode() === "local" ? 0 : costs,
  cost_per_success_usd:
    mode() === "local"
      ? 0
      : costs !== null && sum("success")
        ? costs / sum("success")
        : null,
  results,
};
mkdirSync("reports", { recursive: true });
writeFileSync(
  "reports/eval-" + mode() + ".json",
  JSON.stringify(report, null, 2) + "\n",
);
if (report.mode === "local") {
  const updated = [
    "<!-- eval-local:start -->",
    "| Local planner, " +
      report.attempts +
      " supplied cases | Measured result |",
    "| --- | ---: |",
    "| Availability-aware task success | " +
      report.success +
      " / " +
      report.attempts +
      " |",
    "| Literal expected behavior demonstrated | " +
      report.literal_pass +
      " / " +
      report.attempts +
      " |",
    "| Observed constraint violations | " + report.violations + " |",
    "| Mean MCP calls per intent | " + report.average_tool_calls + " |",
    "| Mean / p95 end-to-end latency | " +
      report.average_latency_ms +
      " / " +
      report.p95_latency_ms +
      " ms |",
    "| Model cost | $0 |",
    "<!-- eval-local:end -->",
  ].join("\n");
  const readme = readFileSync("README.md", "utf8");
  writeFileSync(
    "README.md",
    readme.replace(
      /<!-- eval-local:start -->[\s\S]*?<!-- eval-local:end -->/,
      () => updated,
    ),
  );
}
console.log(JSON.stringify({ ...report, results: undefined }, null, 2));
if (report.success < report.attempts) process.exitCode = 1;
