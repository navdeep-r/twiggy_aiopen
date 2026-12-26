import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../server/index";
import { readDataset } from "../server/db";

test("held-out turns retain exclusions, handle a swap, and bind the second approval to the quote", async (t) => {
  delete process.env.DATABASE_URL;
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.TWIGGY_DATA_DIR = "memory://";
  const srv = await start(0),
    base = "http://127.0.0.1:" + srv.port;
  t.after(srv.close);
  let token = "";
  async function post(p: string, b: any, withCookie = false) {
    const r = await fetch(base + p, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(withCookie ? { Cookie: "twiggy=" + token } : {}),
      },
      body: JSON.stringify(b),
    });
    assert.ok(r.ok, p + " " + r.status);
    return r;
  }
  const p = { city: "Bengaluru", diet: "veg", allergens: [], budget: 6000 };
  token = (await (await post("/api/eval/token", p)).json()).token;
  const call = async (name: string, args: any = {}) =>
    (await post("/api/commerce/" + name, args)).json();
  const chat = async (message: string) =>
    (await (await post("/api/chat", { message })).text())
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  await t.test(
    "failed swap retires the quote until a fresh preview is approved",
    async () => {
      await call("add_to_cart", { dish_id: "D0001" });
      const original = (await chat("checkout")).find(
        (e) => e.type === "preview",
      );
      const failed = await chat("swap the dosa for unicorn soup");
      assert.ok(
        failed.some(
          (e) => e.type === "text" && e.text.includes("couldn’t find"),
        ),
      );
      assert.deepEqual((await call("view_cart")).items, original.cart.items);
      const premature = await chat("yes");
      assert.ok(
        premature.some(
          (e) => e.type === "text" && e.text.includes("no active preview"),
        ),
      );
      const orders = async () =>
        (
          await (
            await fetch(base + "/api/orders", {
              headers: { Authorization: "Bearer " + token },
            })
          ).json()
        ).orders;
      assert.equal((await orders()).length, 0);
      const old = await fetch(base + "/api/commerce/place_order", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirmation_id: original.confirmation_id }),
      });
      assert.equal((await old.json()).code, "CONFIRMATION_EXPIRED");
      const fresh = (await chat("checkout")).find((e) => e.type === "preview");
      assert.notEqual(fresh.confirmation_id, original.confirmation_id);
      assert.ok((await chat("yes")).some((e) => e.type === "order"));
      assert.equal((await orders()).length, 1);
    },
  );
  const first = await chat(
    "something spicy under ₹300 with no peanuts within 30 minutes",
  );
  const q = first.find((e) => e.type === "preview");
  assert.ok(q);
  assert.ok(q.cart.constraints.allergens.includes("peanut"));
  await chat("make it two");
  let b = await call("view_cart");
  assert.equal(b.items[0].quantity, 1);
  const old = b.items[0].dish;
  await chat(
    "swap the " + old.name.split(" (")[0] + " for something less spicy",
  );
  b = await call("view_cart");
  // A swap with no eligible replacement must preserve the old line atomically.
  assert.equal(b.items.length, 1);
  assert.ok(
    b.items[0].dish.id === old.id ||
      b.items[0].dish.spice_level < old.spice_level,
  );
  assert.ok(!b.items[0].dish.allergens.includes("peanut"));
  assert.ok(b.total < 300);
  await call("add_to_cart", {
    dish_id: b.items[0].dish.id,
    operation: "remove",
  });
  const unknown = await chat(
    "order something spicy with no peanuts and sesame",
  );
  assert.ok(unknown.some((e) => e.type === "text" && e.text.includes("?")));
  assert.equal((await call("view_cart")).items.length, 0);
  await call("add_to_cart", { dish_id: "D0001" });
  await chat("make it two");
  b = await call("view_cart");
  assert.equal(b.items[0].quantity, 2);
  await chat("swap the dosa for rava upma");
  b = await call("view_cart");
  assert.equal(b.items.length, 1);
  assert.match(b.items[0].dish.name, /Rava Upma/i);
  assert.equal(b.items[0].quantity, 2);
  await call("add_to_cart", {
    dish_id: b.items[0].dish.id,
    operation: "remove",
  });
  const r = await call("search_restaurants", { restaurant_id: "R007" });
  const seed = readDataset("restaurants").find((x: any) => x.id === "R007");
  assert.ok(seed.description);
  assert.ok(!JSON.stringify(r).includes(seed.description));
  assert.ok(!JSON.stringify(r).includes('"description"'));
  const safe = (await call("search_restaurants", { restaurant_id: "R001" }))
    .restaurants[0].matches[0];
  await call("add_to_cart", {
    dish_id: safe.id,
    quantity: Math.ceil(2001 / safe.price),
  });
  const expensive = (await chat("checkout")).find((e) => e.type === "preview");
  assert.ok(expensive.requires_second_approval);
  const firstYes = await chat("yes");
  assert.ok(firstYes.some((e) => e.type === "high_approval"));
  assert.ok(!firstYes.some((e) => e.type === "order"));
  const earlyYes = await chat("yes");
  assert.ok(earlyYes.some((e) => e.code === "SECOND_APPROVAL_REQUIRED"));
  await post(
    "/api/approval/" + expensive.confirmation_id,
    { total: expensive.cart.total },
    true,
  );
  assert.ok((await chat("yes")).some((e) => e.type === "order"));
  assert.ok(!(await chat("yes")).some((e) => e.type === "order"));
  const options = (await chat("Find a dessert under 300 without peanuts")).find(
    (e) => e.type === "choices",
  );
  assert.ok(options, "Expected matching dessert options");
  {
    await chat("add " + options.items[0].id);
    b = await call("view_cart");
    assert.ok(b.constraints.allergens.includes("peanut"));
    assert.ok(b.total < 300);
  }
});
