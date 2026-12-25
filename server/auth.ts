import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import type { Request, Response } from "express";
import { database, one, json, type Query } from "./db";
import { profileSchema, reject, type Profile } from "./schema";
const derive = promisify(scrypt);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const supabase =
  process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY
    ? () =>
        createClient(
          process.env.SUPABASE_URL!,
          process.env.SUPABASE_ANON_KEY!,
          { auth: { persistSession: false, autoRefreshToken: false } },
        )
    : null;
export const credentials = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  password: z.string().min(8).max(128),
});
async function issue(tx: Query, id: string) {
  const token = "tw_" + randomBytes(32).toString("base64url");
  await tx.execute(
    sql`insert into tokens values(${digest(token)},${id},now()+interval '24 hours')`,
  );
  return token;
}
export async function evalToken(profile: Profile) {
  return database().transaction(async (tx) => {
    const id = randomUUID();
    await tx.execute(
      sql`insert into users(id,profile) values(${id},${json(profile)})`,
    );
    return issue(tx, id);
  });
}
async function externalUser(external: string, profile?: Profile) {
  return database().transaction(async (tx) => {
    const id = randomUUID();
    await tx.execute(
      sql`insert into users(id,external_id,profile) values(${id},${external},${json(profile ?? profileSchema.parse({ city: "Bengaluru", diet: "veg" }))}) on conflict(external_id) do nothing`,
    );
    return (
      await one(tx, sql`select id from users where external_id=${external}`)
    ).id as string;
  });
}
export async function login(signup: boolean, body: unknown) {
  const { email, password } = credentials.parse(body);
  const profile = signup
    ? profileSchema.parse((body as any).profile)
    : undefined;
  if (supabase) {
    const sb = supabase();
    const { data, error } = signup
      ? await sb.auth.signUp({
          email,
          password,
          options: { data: { profile } },
        })
      : await sb.auth.signInWithPassword({ email, password });
    if (error || !data.user)
      reject("AUTH_FAILED", "Account request failed.", 401);
    if (!data.session) return { verify_email: true };
    const meta = profileSchema.safeParse(data.user.user_metadata?.profile);
    const id = await externalUser(
      data.user.id,
      profile ?? (meta.success ? meta.data : undefined),
    );
    return { token: await issue(database(), id) };
  }
  if (signup) {
    const salt = randomBytes(16).toString("hex");
    const hash = ((await derive(password, salt, 64)) as Buffer).toString("hex");
    return database().transaction(async (tx) => {
      const id = randomUUID();
      const added = await one(
        tx,
        sql`insert into users(id,email,password_hash,profile) values(${id},${email},${salt + ":" + hash},${json(profile)}) on conflict(email) do nothing returning id`,
      );
      if (!added)
        reject("ACCOUNT_UNAVAILABLE", "Unable to create this account.", 409);
      return { token: await issue(tx, id) };
    });
  }
  const u = await one(
    database(),
    sql`select id,password_hash from users where email=${email}`,
  );
  const [salt, expected] = (
    u?.password_hash ?? "00000000000000000000000000000000:" + "00".repeat(64)
  ).split(":");
  const candidate = (await derive(password, salt, 64)) as Buffer;
  if (!timingSafeEqual(candidate, Buffer.from(expected, "hex")) || !u)
    reject("AUTH_FAILED", "Email or password is incorrect.", 401);
  return { token: await issue(database(), u.id) };
}
export function bearer(req: Request, cookie = true) {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  if (cookie)
    return req.headers.cookie?.match(/(?:^|;\s*)twiggy=([\w.-]+)/)?.[1];
}
export async function principal(token?: string): Promise<string> {
  if (!token)
    reject("UNAUTHENTICATED", "Sign in or use a Twiggy bearer token.", 401);
  if (token.startsWith("tw_")) {
    const row = await one(
      database(),
      sql`select owner from tokens where digest=${digest(token)} and expires_at>now()`,
    );
    if (row) return row.owner;
  } else if (supabase && process.env.PUBLIC_ORIGIN) {
    const { data, error } = await supabase().auth.getUser(token);
    if (data.user && !error) {
      const payload = JSON.parse(
        Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
      );
      const expected = process.env.PUBLIC_ORIGIN + "/mcp";
      if ([payload.aud].flat().includes(expected))
        return externalUser(data.user.id);
    }
  }
  return reject("UNAUTHENTICATED", "Invalid or expired token.", 401);
}
export async function revoke(token: string) {
  await database().execute(
    sql`delete from tokens where digest=${digest(token)}`,
  );
}
export function session(res: Response, token: string) {
  res.cookie("twiggy", token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.PUBLIC_ORIGIN?.startsWith("https://"),
    maxAge: 86400000,
    path: "/",
  });
}
