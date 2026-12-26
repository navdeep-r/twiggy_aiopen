import "dotenv/config";
import assert from "node:assert/strict";
import { start } from "../server/index";
assert.ok(
  process.env.GOOGLE_GENERATIVE_AI_API_KEY,
  "Set GOOGLE_GENERATIVE_AI_API_KEY to run live dialogue checks.",
);
delete process.env.DATABASE_URL;
process.env.TWIGGY_DATA_DIR = "memory://";
const srv = await start(0),
  base = "http://127.0.0.1:" + srv.port;
async function post(path: string, body: unknown, token?: string) {
  const r = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.ok(r.ok, path + " HTTP " + r.status);
  return r;
}
try {
  const { token } = await (
    await post("/api/eval/token", {
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      budget: 1200,
    })
  ).json();
  const call = async (name: string, args: unknown = {}) =>
    (await post("/api/commerce/" + name, args, token)).json();
  const talk = async (message: string) => {
    const events: any[] = (
      await (await post("/api/chat", { message }, token)).text()
    )
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    assert.ok(
      !events.some((e) => e.type === "error"),
      events
        .filter((e) => e.type === "error")
        .map((e) => e.message)
        .join("; "),
    );
    return events;
  };
  await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
  await talk("Make that two portions");
  let cart = await call("view_cart");
  assert.equal(cart.items[0].quantity, 2);
  console.log("PASS: live model resolved a quantity edit");
  await new Promise((r) => setTimeout(r, 6500));
  await talk(
    "Could you replace the dosa with a less spicy dish from the same restaurant?",
  );
  cart = await call("view_cart");
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].quantity, 2);
  assert.ok(cart.items[0].dish.spice_level < 4);
  assert.equal(cart.restaurant_id, "R001");
  assert.ok(!cart.items[0].dish.allergens.includes("peanut"));
  console.log(
    "PASS: live model swapped the dish, preserving quantity, restaurant and allergies",
  );
  await talk("yes");
  assert.equal((await call("view_cart")).items.length, 0);
  console.log("PASS: checkout required the later explicit approval");
} finally {
  await srv.close();
}
