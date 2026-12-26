import test from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { start } from "../server/index";
import { mcpClient } from "../server/tools";
import { database, one } from "../server/db";
import { tick } from "../server/commerce";

test("real Streamable HTTP, isolated accounts, atomic checkout and order simulator", async (t) => {
  process.env.TWIGGY_DATA_DIR = "memory://";
  if (process.env.TEST_DATABASE_URL)
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  else delete process.env.DATABASE_URL;
  const srv = await start(0),
    base = "http://127.0.0.1:" + srv.port;
  const post = (p: string, b: any, token?: string) =>
    fetch(base + p, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(b),
    });
  const account = async (profile: any) =>
    (await (await post("/api/eval/token", profile)).json()).token;
  const profile = {
    diet: "veg",
    allergens: ["peanuts"],
    city: "Bengaluru",
    budget: 5000,
  };
  const token = await account(profile),
    other = await account(profile);
  const c = await mcpClient(token, base),
    d = await mcpClient(other, base);
  t.after(async () => {
    await c.close();
    await d.close();
    await srv.close();
  });
  const call = async (name: string, args: any = {}, client = c) => {
    const r = await client.callTool({ name, arguments: args });
    return r.isError
      ? JSON.parse((r.content as any[])[0].text)
      : (r.structuredContent as any);
  };
  await t.test(
    "friends can contribute through a scoped invitation; only the host can check out",
    async () => {
      await call("add_to_cart", { dish_id: "D0001" });
      const quote = await call("preview_order");
      const invite = await (await post("/api/groups", {}, token)).json();
      const route = "/api/groups/" + invite.id;
      const view = () =>
        fetch(base + route, { headers: { Authorization: "Bearer " + other } });
      assert.equal((await fetch(base + route)).status, 401);
      const options = await (await view()).json();
      assert.ok(options.dishes.length);
      assert.equal(options.address, undefined);
      const contribution = {
        dish_id: options.dishes[0].id,
        version: options.version,
      };
      assert.equal((await post(route, contribution, other)).status, 200);
      assert.equal((await post(route, contribution, other)).status, 409);
      assert.equal((await call("view_cart", {}, d)).items.length, 0);
      assert.equal(
        (await call("place_order", { confirmation_id: quote.confirmation_id }))
          .code,
        "STALE_PREVIEW",
      );
      const fresh = await call("preview_order");
      assert.equal(
        (
          await call(
            "place_order",
            { confirmation_id: fresh.confirmation_id },
            d,
          )
        ).code,
        "INVALID_CONFIRMATION",
      );
      assert.ok(
        (await call("place_order", { confirmation_id: fresh.confirmation_id }))
          .order_id,
      );
      assert.equal((await view()).status, 404);
    },
  );
  await t.test(
    "swapping into an existing cart line preserves both quantities",
    async () => {
      await call("add_to_cart", { dish_id: "D0001" });
      await call("add_to_cart", { dish_id: "D0003", quantity: 2 });
      const swapped = await call("add_to_cart", {
        operation: "swap",
        replace_dish_id: "D0001",
        dish_id: "D0003",
        quantity: 1,
      });
      assert.equal(swapped.items.length, 1);
      assert.equal(swapped.items[0].quantity, 3);
      await call("add_to_cart", { operation: "remove", dish_id: "D0003" });
    },
  );
  assert.equal((await c.listTools()).tools.length, 8);
  assert.equal((await post("/mcp", {})).status, 401);
  assert.ok((await call("get_menu", { restaurant_id: "R001" })).dishes.length);
  const found = await call("search_restaurants", {
    max_price: 299,
    min_spice: 4,
    max_eta: 30,
  });
  assert.ok(found.restaurants.length);
  const dish = found.restaurants[0].matches[0];
  const oid = crypto.randomUUID();
  assert.equal(
    (await call("place_order", { confirmation_id: oid })).code,
    "INVALID_CONFIRMATION",
  );
  assert.equal(
    (await call("add_to_cart", { dish_id: dish.id })).items.length,
    1,
  );
  assert.equal((await call("view_cart", {}, d)).items.length, 0);
  let q = await call("preview_order");
  await call("add_to_cart", {
    dish_id: dish.id,
    quantity: 2,
    operation: "set",
  });
  assert.equal(
    (await call("place_order", { confirmation_id: q.confirmation_id })).code,
    "STALE_PREVIEW",
  );
  q = await call("preview_order");
  assert.equal(
    (await call("place_order", { confirmation_id: q.confirmation_id }, d)).code,
    "INVALID_CONFIRMATION",
  );
  const [a, b] = await Promise.all([
    call("place_order", { confirmation_id: q.confirmation_id }),
    call("place_order", { confirmation_id: q.confirmation_id }),
  ]);
  assert.ok(a.order_id);
  assert.equal(a.order_id, b.order_id);
  assert.equal(
    (await call("track_order", { order_id: a.order_id }, d)).code,
    "NOT_FOUND",
  );
  for (const status of [
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ]) {
    await database().execute(
      sql`update orders set due_at=now()-interval '1 second' where id=${a.order_id}`,
    );
    await tick();
    assert.equal(
      (await call("track_order", { order_id: a.order_id })).status,
      status,
    );
  }
  assert.equal(
    (await call("cancel_order", { order_id: a.order_id })).code,
    "TOO_LATE",
  );
  await call("add_to_cart", {
    dish_id: dish.id,
    quantity: Math.ceil(2001 / dish.price),
  });
  q = await call("preview_order");
  assert.ok(q.requires_second_approval);
  assert.equal(
    (await call("place_order", { confirmation_id: q.confirmation_id })).code,
    "SECOND_APPROVAL_REQUIRED",
  );
  const approval = await fetch(base + "/api/approval/" + q.confirmation_id, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: "twiggy=" + token },
    body: JSON.stringify({ total: q.cart.total }),
  });
  assert.equal(approval.status, 200);
  const o = await call("place_order", { confirmation_id: q.confirmation_id });
  assert.equal(
    (await call("cancel_order", { order_id: o.order_id })).status,
    "CANCELLED",
  );
  for (const [where, code] of [
    [sql`not r.is_open`, "CLOSED"],
    [sql`r.is_open and d.veg_type='nonveg'`, "DIET_CONFLICT"],
    [
      sql`r.is_open and d.veg_type='veg' and 'peanut'=any(d.allergens)`,
      "ALLERGEN_CONFLICT",
    ],
  ] as const) {
    const r = await one(
      database(),
      sql`select d.id from dishes d join restaurants r on d.restaurant_id=r.id where r.city='Bengaluru' and ${where} limit 1`,
    );
    assert.equal((await call("add_to_cart", { dish_id: r.id })).code, code);
  }
  assert.equal(
    (await call("add_to_cart", { dish_id: dish.id, quantity: 100 })).code,
    "OVER_BUDGET",
  );
  assert.equal((await call("view_cart")).items.length, 0);
  await call("add_to_cart", { dish_id: dish.id });
  q = await call("preview_order");
  await database().execute(
    sql`update previews set expires_at=now()-interval '1 second' where id=${q.confirmation_id}`,
  );
  assert.equal(
    (await call("place_order", { confirmation_id: q.confirmation_id })).code,
    "CONFIRMATION_EXPIRED",
  );
});
