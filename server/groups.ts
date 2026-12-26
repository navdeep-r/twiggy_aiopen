import { randomUUID } from "node:crypto";
import type { Express, Request } from "express";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { cart, changeCart, search } from "./commerce";
import { database, lockUser, one } from "./db";
import { reject, searchSchema, type Profile } from "./schema";

export function groupRoutes(
  app: Express,
  authenticated: (r: Request) => Promise<string>,
) {
  app.post("/api/groups", async (req, res) => {
    const owner = await authenticated(req);
    const id = await database().transaction(async (tx) => {
      const host = await lockUser(tx, owner);
      if (!(await cart(tx, owner, host)).restaurant_id)
        reject("EMPTY_CART", "Add a dish before inviting friends.");
      const link = randomUUID();
      await tx.execute(
        sql`update users set group_id=${link},group_expires=now()+interval '1 hour' where id=${owner}`,
      );
      return link;
    });
    res.json({ id });
  });
  app.delete("/api/groups", async (req, res) => {
    const owner = await authenticated(req);
    await database().execute(
      sql`update users set group_id=null where id=${owner}`,
    );
    res.json({ closed: true });
  });
  for (const method of ["get", "post"] as const)
    app[method]("/api/groups/:id", async (req, res) => {
      const guest = await authenticated(req);
      const link = z.string().uuid().parse(req.params.id);
      const edit =
        method === "post"
          ? z
              .object({ dish_id: z.string(), version: z.number().int() })
              .parse(req.body)
          : null;
      const result = await database().transaction(async (tx) => {
        const host = await one(
          tx,
          sql`select id,profile,limits,version from users where group_id=${link} and group_expires>now() for update`,
        );
        if (!host)
          reject(
            "LINK_CLOSED",
            "This invitation has expired or was closed.",
            404,
          );
        const { profile }: { profile: Profile } = await one(
          tx,
          sql`select profile from users where id=${guest}`,
        );
        const current = await cart(tx, host.id, host);
        if (!current.restaurant_id)
          reject("EMPTY_CART", "The host cart is empty.");
        const common = { diet: profile.diet, allergens: profile.allergens };
        const options = async (total: number) => {
          const f = searchSchema.parse({
            ...common,
            restaurant_id: current.restaurant_id,
            max_price: Math.max(
              0,
              Math.min(
                profile.budget,
                Math.min(
                  host.profile.budget,
                  host.limits.max_total ?? Infinity,
                ) - total,
              ),
            ),
          });
          return (await search(tx, host.profile, f, host.limits))
            .restaurants[0];
        };
        let available = await options(current.total);
        let version = host.version;
        if (edit) {
          if (version !== edit.version)
            reject(
              "STALE_CART",
              "The group cart changed. Refresh the dish list.",
              409,
            );
          if (
            !available?.matches.some(
              (d: { id: string }) => d.id === edit.dish_id,
            )
          )
            reject("INELIGIBLE", "Choose a dish available to this group.");
          const next = await changeCart(tx, host.id, host, {
            dish_id: edit.dish_id,
            quantity: 1,
            operation: "add",
            constraints: common,
          });
          version = next.version;
          host.limits = next.constraints;
          available = await options(next.total);
        }
        return {
          version,
          restaurant: available?.name ?? current.restaurant_id,
          dishes: available?.matches ?? [],
        };
      });
      res.json(result);
    });
}
