import "dotenv/config";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle as embedded } from "drizzle-orm/pglite";
import { drizzle as postgres } from "drizzle-orm/node-postgres";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { sql, type SQL } from "drizzle-orm";
import type { Profile } from "./schema";

export interface Query {
  execute(q: SQL): Promise<{ rows: any[] }>;
}
interface Database extends Query {
  transaction<T>(work: (tx: Query) => Promise<T>): Promise<T>;
}
let db: Database;
let closeConnection: () => Promise<void>;
export const database = () => db;
export const rows = async (q: Query, statement: SQL) =>
  (await q.execute(statement)).rows;
export const one = async (q: Query, statement: SQL) =>
  (await rows(q, statement))[0];
export const json = (o: unknown) => sql`${JSON.stringify(o)}::jsonb`;
export const readDataset = (name: string) =>
  JSON.parse(readFileSync(resolve("data", name + ".json"), "utf8"));
export async function openDatabase() {
  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    db = postgres(pool);
    closeConnection = () => pool.end();
  } else {
    const path = process.env.TWIGGY_DATA_DIR || ".local/postgres";
    if (path !== "memory://") mkdirSync(path, { recursive: true });
    const local = new PGlite(path);
    db = embedded(local);
    closeConnection = () => local.close();
  }
  await db.transaction(async (tx) => {
    for (const statement of readFileSync("server/schema.sql", "utf8")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await tx.execute(sql.raw(statement));
    // The service database role owns these tables. API roles have no direct access.
    for (const table of [
      "restaurants",
      "dishes",
      "users",
      "tokens",
      "cart_lines",
      "previews",
      "orders",
      "order_events",
    ]) {
      await tx.execute(
        sql.raw("alter table " + table + " enable row level security"),
      );
    }
    if (!(await one(tx, sql`select 1 from restaurants limit 1`))) {
      await tx.execute(
        sql`insert into restaurants select * from jsonb_populate_recordset(null::restaurants,${json(readDataset("restaurants"))})`,
      );
      await tx.execute(
        sql`insert into dishes select * from jsonb_populate_recordset(null::dishes,${json(readDataset("dishes"))})`,
      );
    }
  });
}
export const closeDatabase = () => closeConnection();
export async function lockUser(
  tx: Query,
  id: string,
): Promise<{ profile: Profile; version: number; limits: any }> {
  const user = await one(
    tx,
    sql`select profile,version,limits from users where id=${id} for update`,
  );
  if (!user) throw Error("Unknown user");
  return user;
}
