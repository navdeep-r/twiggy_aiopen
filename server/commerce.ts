import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { database, json, one, rows, lockUser, type Query } from "./db";
import {
  addSchema,
  searchSchema,
  reject,
  statuses,
  type Profile,
  type Limits,
  type Dish,
  type Cart,
} from "./schema";

const accepted: Record<Profile["diet"], string[]> = {
  veg: ["veg"],
  jain: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};
function matchesDiet(d: Dish, diet?: Profile["diet"]) {
  return (
    !diet ||
    (accepted[diet].includes(d.veg_type) &&
      (diet !== "jain" || d.jain_friendly))
  );
}
function allowed(d: Dish, p: Profile, c: Limits) {
  return (
    matchesDiet(d, p.diet) &&
    matchesDiet(d, c.diet) &&
    !d.allergens.some((a) =>
      [...p.allergens, ...(c.allergens ?? [])].some((b) => a === b),
    )
  );
}
function mergeLimits(old: Limits, extra: Limits = {}): Limits {
  const priority = ["jain", "veg", "eggetarian", "nonveg"] as const;
  return {
    ...old,
    ...extra,
    diet: priority.find((x) => x === old.diet || x === extra.diet),
    allergens: [
      ...new Set([...(old.allergens ?? []), ...(extra.allergens ?? [])]),
    ],
    max_total:
      old.max_total !== undefined && extra.max_total !== undefined
        ? Math.min(old.max_total, extra.max_total)
        : (extra.max_total ?? old.max_total),
    max_eta:
      Math.min(old.max_eta ?? Infinity, extra.max_eta ?? Infinity) === Infinity
        ? undefined
        : Math.min(old.max_eta ?? Infinity, extra.max_eta ?? Infinity),
  };
}
async function catalogue(tx: Query, p: Profile) {
  const center = await one(
    tx,
    sql`select percentile_cont(0.5) within group(order by lat) lat, percentile_cont(0.5) within group(order by lng) lng from restaurants where city=${p.city}`,
  );
  const lat = p.lat ?? center.lat,
    lng = p.lng ?? center.lng;
  return {
    lat,
    lng,
    eta: sql`(d.prep_minutes+ceil(3 * 6371 * 2 * asin(sqrt(least(1.0,power(sin(radians(r.lat-${lat}::float8)/2),2)+cos(radians(${lat}::float8))*cos(radians(r.lat))*power(sin(radians(r.lng-${lng}::float8)/2),2))))))::int`,
  };
}
function cityAddress(p: Profile) {
  return p.lat === undefined
    ? (p.address || p.city) + " · city reference ETA"
    : p.address || p.lat + ", " + p.lng;
}
export async function search(
  tx: Query,
  p: Profile,
  f: z.infer<typeof searchSchema>,
  existing: Limits = {},
) {
  const { eta } = await catalogue(tx, p),
    c = mergeLimits(existing, f);
  const filters = [
    sql`r.city=${p.city}`,
    sql`r.is_open`,
    sql`d.price*${f.quantity}::int<=${Math.min(p.budget, c.max_total ?? Infinity, f.max_price === undefined ? Infinity : f.max_price * f.quantity)}::numeric`,
  ];
  if (f.restaurant_id) filters.push(sql`r.id=${f.restaurant_id}`);
  if (f.restaurant_name)
    filters.push(sql`lower(r.name)=lower(${f.restaurant_name})`);
  if (f.cuisine) filters.push(sql`lower(r.cuisine)=lower(${f.cuisine})`);
  if (f.query)
    filters.push(
      sql`position(lower(${f.query}) in lower(d.name || ' ' || r.name || ' ' || r.cuisine))>0`,
    );
  if (f.min_rating) filters.push(sql`r.rating>=${f.min_rating}`);
  if (f.veg) filters.push(sql`d.veg_type='veg'`);
  for (const dt of [p.diet, c.diet])
    if (dt) {
      filters.push(
        sql`d.veg_type in (select jsonb_array_elements_text(${json(accepted[dt])}))`,
      );
      if (dt === "jain") filters.push(sql`d.jain_friendly`);
    }
  filters.push(
    sql`not exists(select 1 from jsonb_array_elements_text(${json([...p.allergens, ...(c.allergens ?? [])])}) a where a=any(d.allergens))`,
  );
  if (c.max_eta !== undefined) filters.push(sql`${eta}<=${c.max_eta}`);
  if (c.min_spice !== undefined)
    filters.push(sql`d.spice_level>=${c.min_spice}`);
  if (c.max_spice !== undefined)
    filters.push(sql`d.spice_level<=${c.max_spice}`);
  const result = await rows(
    tx,
    sql`select to_jsonb(r) as restaurant,to_jsonb(d) || jsonb_build_object('eta_minutes',${eta}) as dish from dishes d join restaurants r on d.restaurant_id=r.id where ${sql.join(filters, sql` and `)} order by d.rating desc,d.price,d.id`,
  );
  const groups = new Map<string, any>();
  for (const { restaurant, dish } of result) {
    if (!groups.has(restaurant.id) && groups.size < f.limit)
      groups.set(restaurant.id, { ...restaurant, matches: [] });
    const group = groups.get(restaurant.id);
    if (group && group.matches.length < 4) group.matches.push(dish);
  }
  return { restaurants: [...groups.values()] };
}
export async function menu(tx: Query, p: Profile, id: string) {
  if (
    !(await one(
      tx,
      sql`select id from restaurants where id=${id} and city=${p.city}`,
    ))
  )
    reject("NOT_FOUND", "Restaurant unavailable in your city.", 404);
  const { eta } = await catalogue(tx, p);
  return {
    restaurant_id: id,
    dishes: (
      await rows(
        tx,
        sql`select d.*,${eta} eta_minutes from dishes d join restaurants r on r.id=d.restaurant_id where r.id=${id} order by d.id`,
      )
    ).filter((d) => allowed(d as Dish, p, {})),
  };
}
type UserState = Awaited<ReturnType<typeof lockUser>>;
export async function cart(tx: Query, id: string, u: UserState): Promise<Cart> {
  const { eta } = await catalogue(tx, u.profile);
  const lines = await rows(
    tx,
    sql`select to_jsonb(d) || jsonb_build_object('eta_minutes',${eta}) dish, l.quantity from cart_lines l join dishes d on l.dish_id=d.id join restaurants r on d.restaurant_id=r.id where owner=${id} order by d.id`,
  );
  return {
    items: lines.map((r) => ({ dish: r.dish, quantity: r.quantity })),
    version: u.version,
    total: lines.reduce((s, l) => s + l.dish.price * l.quantity, 0),
    eta_minutes: Math.max(0, ...lines.map((l) => l.dish.eta_minutes)),
    restaurant_id: lines[0]?.dish.restaurant_id ?? null,
    address: cityAddress(u.profile),
    constraints: u.limits,
  };
}
async function validate(tx: Query, p: Profile, b: Cart) {
  if (!b.items.length) reject("EMPTY_CART", "Your cart is empty.");
  const r = await one(
    tx,
    sql`select city,is_open from restaurants where id=${b.restaurant_id}`,
  );
  if (!r?.is_open || r.city !== p.city)
    reject("CLOSED", "Restaurant is closed or outside your city.");
  for (const { dish } of b.items) {
    if (!matchesDiet(dish, p.diet) || !matchesDiet(dish, b.constraints.diet))
      reject("DIET_CONFLICT", "Dish conflicts with the requested diet.");
    if (!allowed(dish, p, b.constraints))
      reject("ALLERGEN_CONFLICT", "Dish contains an excluded allergen.");
    if (
      dish.spice_level < (b.constraints.min_spice ?? 0) ||
      dish.spice_level > (b.constraints.max_spice ?? 5)
    )
      reject("SPICE_CONFLICT", "Dish falls outside your spice preference.");
  }
  if (b.total > Math.min(p.budget, b.constraints.max_total ?? Infinity))
    reject("OVER_BUDGET", "Cart exceeds your spending limit.");
  if (b.eta_minutes > (b.constraints.max_eta ?? Infinity))
    reject("ETA_CONFLICT", "Cart exceeds your delivery time limit.");
}
export async function changeCart(
  tx: Query,
  id: string,
  u: UserState,
  a: z.infer<typeof addSchema>,
) {
  const before = await cart(tx, id, u);
  if (a.operation === "remove" || a.operation === "swap") {
    const old = a.operation === "swap" ? a.replace_dish_id : a.dish_id;
    if (!before.items.some((l) => l.dish.id === old))
      reject("MISSING_LINE", "Choose an existing cart item.");
    await tx.execute(
      sql`delete from cart_lines where owner=${id} and dish_id=${old}`,
    );
  }
  if (a.operation !== "remove") {
    const d = await one(
      tx,
      sql`select restaurant_id from dishes where id=${a.dish_id}`,
    );
    if (!d) reject("NOT_FOUND", "Unknown dish.", 404);
    const remaining = await cart(tx, id, u);
    if (remaining.restaurant_id && remaining.restaurant_id !== d.restaurant_id)
      reject(
        "DIFFERENT_RESTAURANT",
        "Finish or clear the existing restaurant cart first.",
      );
    const n =
      a.quantity +
      (a.operation === "add" || a.operation === "swap"
        ? (remaining.items.find((l) => l.dish.id === a.dish_id)?.quantity ?? 0)
        : 0);
    if (n > 100) reject("QUANTITY_LIMIT", "Maximum 100 per item.");
    await tx.execute(
      sql`insert into cart_lines values(${id},${a.dish_id},${n}) on conflict(owner,dish_id) do update set quantity=excluded.quantity`,
    );
  }
  const limits = mergeLimits(u.limits, a.constraints);
  const next = await cart(tx, id, { ...u, version: u.version + 1, limits });
  if (next.items.length && a.operation !== "remove")
    await validate(tx, u.profile, next);
  if (!next.items.length) next.constraints = {};
  await tx.execute(
    sql`update users set group_id=case when ${!next.items.length} then null else group_id end,version=${next.version},limits=${json(next.constraints)} where id=${id}`,
  );
  return next;
}
export async function preview(tx: Query, id: string, u: UserState) {
  const b = await cart(tx, id, u);
  await validate(tx, u.profile, b);
  const confirmation_id = randomUUID(),
    expires_at = new Date(Date.now() + 300000).toISOString();
  await tx.execute(
    sql`insert into previews(id,owner,version,quote,expires_at) values(${confirmation_id},${id},${b.version},${json(b)},${expires_at})`,
  );
  return {
    confirmation_id,
    expires_at,
    cart: b,
    requires_second_approval: b.total > 2000,
  };
}
async function liveQuote(tx: Query, id: string, u: UserState, qid: string) {
  const q = await one(
    tx,
    sql`select * from previews where id=${qid} and owner=${id} for update`,
  );
  if (!q) reject("INVALID_CONFIRMATION", "Unknown confirmation.", 404);
  if (new Date(q.expires_at).getTime() <= Date.now())
    reject("CONFIRMATION_EXPIRED", "Preview expired. Request a fresh preview.");
  if (q.version !== u.version)
    reject("STALE_PREVIEW", "Cart or profile changed. Preview again.");
  return q;
}
export async function approveHighValue(
  tx: Query,
  id: string,
  u: UserState,
  qid: string,
) {
  const q = await liveQuote(tx, id, u, qid);
  if (q.quote.total <= 2000)
    reject("APPROVAL_UNNEEDED", "Standard confirmation is sufficient.");
  await tx.execute(sql`update previews set approved=true where id=${qid}`);
}
export async function track(tx: Query, id: string, oid: string) {
  const o = await one(
    tx,
    sql`select id order_id,status,snapshot cart,created_at from orders where id=${oid} and owner=${id}`,
  );
  if (!o) reject("NOT_FOUND", "Order not found.", 404);
  return {
    ...o,
    created_at: new Date(o.created_at).toISOString(),
    events: (
      await rows(
        tx,
        sql`select status,at from order_events where order_id=${oid} order by at`,
      )
    ).map((e) => ({ ...e, at: new Date(e.at).toISOString() })),
  };
}
export async function place(tx: Query, id: string, u: UserState, qid: string) {
  const previous = await one(
    tx,
    sql`select id from orders where preview_id=${qid} and owner=${id}`,
  );
  if (previous) return track(tx, id, previous.id);
  const q = await liveQuote(tx, id, u, qid);
  const b = await cart(tx, id, u);
  await validate(tx, u.profile, b);
  if (b.total !== q.quote.total) reject("STALE_PREVIEW", "Total changed.");
  if (b.total > 2000 && !q.approved)
    reject(
      "SECOND_APPROVAL_REQUIRED",
      "Approve the quoted amount in Twiggy before placing this order.",
    );
  const oid = randomUUID();
  await tx.execute(
    sql`insert into orders(id,owner,preview_id,snapshot,status,due_at) values(${oid},${id},${qid},${json(b)},'PLACED',now()+interval '12 seconds')`,
  );
  await tx.execute(
    sql`insert into order_events(order_id,status) values(${oid},'PLACED')`,
  );
  await tx.execute(sql`delete from cart_lines where owner=${id}`);
  await tx.execute(
    sql`update users set group_id=null,limits='{}',version=version+1 where id=${id}`,
  );
  return track(tx, id, oid);
}
export async function cancel(tx: Query, id: string, oid: string) {
  const o = await one(
    tx,
    sql`select status from orders where owner=${id} and id=${oid} for update`,
  );
  if (!o) reject("NOT_FOUND", "Order not found.", 404);
  if (o.status === "CANCELLED") return track(tx, id, oid);
  if (!["PLACED", "ACCEPTED"].includes(o.status))
    reject("TOO_LATE", "The kitchen has started preparing this order.");
  await tx.execute(
    sql`update orders set status='CANCELLED',due_at=null where id=${oid}`,
  );
  await tx.execute(
    sql`insert into order_events(order_id,status) values(${oid},'CANCELLED')`,
  );
  return track(tx, id, oid);
}
export async function tick() {
  await database().transaction(async (tx) => {
    const due = await rows(
      tx,
      sql`select id,status from orders where due_at<=now() order by due_at limit 50 for update skip locked`,
    );
    for (const o of due) {
      const next = statuses[statuses.indexOf(o.status) + 1];
      await tx.execute(
        sql`update orders set status=${next},due_at=case when ${next}='DELIVERED' then null else due_at+interval '12 seconds' end where id=${o.id}`,
      );
      await tx.execute(
        sql`insert into order_events(order_id,status) values(${o.id},${next})`,
      );
    }
  });
}
