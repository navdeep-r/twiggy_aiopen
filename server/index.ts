import "dotenv/config";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  openDatabase,
  closeDatabase,
  database,
  one,
  rows,
  lockUser,
  json,
} from "./db";
import { approveHighValue, tick } from "./commerce";
import { Fault, reject, profileSchema } from "./schema";
import { evalToken, login, bearer, principal, revoke, session } from "./auth";
import { handleMcp, invoke, operations, type ToolName } from "./tools";
import { groupRoutes } from "./groups";
import { chat, mode } from "./genie";
const names = Object.keys(operations) as ToolName[];
const authenticated = (req: Request) => principal(bearer(req));
const busy = new Set<string>();
const buckets = new Map<string, { count: number; until: number }>();
function limit(req: Request, _res: Response, next: NextFunction) {
  const key = req.socket.remoteAddress ?? "local";
  let b = buckets.get(key);
  if (!b || b.until < Date.now()) {
    b = { count: 0, until: Date.now() + 60000 };
    buckets.set(key, b);
  }
  if (++b.count > 180)
    return next(new Fault("RATE_LIMIT", "Please try again in a minute.", 429));
  next();
}
function fail(e: unknown) {
  return e instanceof Fault
    ? e
    : e instanceof z.ZodError
      ? new Fault(
          "INVALID_INPUT",
          e.issues.map((i) => i.path.join(".") + " " + i.message).join(", "),
        )
      : new Fault("INTERNAL_ERROR", "Unable to complete the request.", 500);
}
export async function start(port = Number(process.env.PORT ?? 3000)) {
  await openDatabase();
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "same-origin");
    if (req.path.startsWith("/api") || req.path === "/mcp")
      res.set("Cache-Control", "no-store");
    const origin = req.headers.origin;
    if (origin && req.method !== "GET") {
      const permit = new Set([
        process.env.PUBLIC_ORIGIN,
        "http://localhost:" + actualPort,
        "http://127.0.0.1:" + actualPort,
      ]);
      if (!permit.has(origin))
        return res
          .status(403)
          .json({ code: "ORIGIN_DENIED", message: "Unrecognized origin." });
    }
    next();
  });
  groupRoutes(app, authenticated);
  app.get("/health", (_req, res) => res.json({ ok: true, agent: mode() }));
  app.post("/api/eval/token", limit, async (req, res) =>
    res
      .status(201)
      .json({ token: await evalToken(profileSchema.parse(req.body)) }),
  );
  for (const route of ["signup", "login"])
    app.post("/api/auth/" + route, limit, async (req, res) => {
      const result = await login(route === "signup", req.body);
      if (result.token) session(res, result.token);
      res.json({ ok: true, verify_email: result.verify_email ?? false });
    });
  app.post("/api/auth/session", limit, async (req, res) => {
    const t = z.string().parse(req.body.token);
    await principal(t);
    session(res, t);
    res.json({ ok: true });
  });
  app.post("/api/auth/logout", async (req, res) => {
    const t = bearer(req);
    if (t) await revoke(t);
    res.clearCookie("twiggy", { path: "/" });
    res.json({ ok: true });
  });
  app.get("/api/profile", async (req, res) => {
    const id = await authenticated(req);
    const u = await one(
      database(),
      sql`select profile from users where id=${id}`,
    );
    res.json({ ...u.profile, agent: mode() });
  });
  app.put("/api/profile", async (req, res) => {
    const id = await authenticated(req);
    const p = profileSchema.parse(req.body);
    await database().transaction(async (tx) => {
      await lockUser(tx, id);
      await tx.execute(
        sql`update users set group_id=null,profile=${json(p)},version=version+1,dialog=dialog-'quote' where id=${id}`,
      );
    });
    res.json(p);
  });
  app.get("/.well-known/oauth-protected-resource/mcp", (_req, res) =>
    res.json({
      resource:
        (process.env.PUBLIC_ORIGIN ?? "http://localhost:" + port) + "/mcp",
      authorization_servers: process.env.SUPABASE_URL
        ? [process.env.SUPABASE_URL + "/auth/v1"]
        : [],
      bearer_methods_supported: ["header"],
    }),
  );
  app.all("/mcp", async (req, res) => {
    let id: string;
    try {
      id = await principal(bearer(req, false));
    } catch (e) {
      res.set(
        "WWW-Authenticate",
        'Bearer resource_metadata="' +
          (process.env.PUBLIC_ORIGIN ?? "http://localhost:" + port) +
          '/.well-known/oauth-protected-resource/mcp"',
      );
      throw e;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST").status(405).end();
      return;
    }
    await handleMcp(req, res, id);
  });
  for (const name of names)
    app.post("/api/commerce/" + name, async (req, res) =>
      res.json(await invoke(name, await authenticated(req), req.body ?? {})),
    );
  app.get("/api/orders", async (req, res) => {
    const id = await authenticated(req);
    res.json({
      orders: await rows(
        database(),
        sql`select id order_id,status,snapshot cart,created_at from orders where owner=${id} order by created_at desc limit 25`,
      ),
    });
  });
  app.get("/api/approval/:id", async (req, res) => {
    const id = await authenticated(req);
    const qid = z.string().uuid().parse(req.params.id);
    const q = await one(
      database(),
      sql`select quote cart,expires_at from previews where id=${qid} and owner=${id}`,
    );
    if (!q) reject("NOT_FOUND", "Preview not found.", 404);
    res.json(q);
  });
  app.post("/api/approval/:id", async (req, res) => {
    if (!req.headers.cookie?.includes("twiggy="))
      reject(
        "SIGN_IN_REQUIRED",
        "Open the approval link in your signed-in Twiggy browser.",
        401,
      );
    const id = await principal(
      req.headers.cookie.match(/(?:^|;\s*)twiggy=([\w.-]+)/)?.[1],
    );
    const qid = z.string().uuid().parse(req.params.id);
    const amount = z.number().positive().parse(req.body.total);
    await database().transaction(async (tx) => {
      const u = await lockUser(tx, id);
      const q = await one(
        tx,
        sql`select quote from previews where id=${qid} and owner=${id}`,
      );
      if (!q || q.quote.total !== amount)
        reject("STALE_PREVIEW", "Review the current amount.");
      await approveHighValue(tx, id, u, qid);
    });
    res.json({ approved: true });
  });
  app.post("/api/chat", async (req, res) => {
    const token = bearer(req),
      id = await principal(token);
    const message = z.string().trim().min(1).max(1600).parse(req.body.message);
    if (busy.has(id))
      reject("BUSY", "Your previous turn is still running.", 409);
    busy.add(id);
    res.set({
      "Content-Type": "application/x-ndjson",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    const send = (type: string, data: any) => {
      if (!res.destroyed) res.write(JSON.stringify({ type, ...data }) + "\n");
    };
    try {
      await chat(id, token!, "http://127.0.0.1:" + actualPort, message, send);
    } catch (e) {
      const err = fail(e);
      if (err.status === 500)
        console.error("Chat failed:", e instanceof Error ? e.name : "unknown");
      send("error", { code: err.code, message: err.message });
    } finally {
      busy.delete(id);
      send("done", {});
      res.end();
    }
  });
  app.get("/api/events", async (req, res) => {
    const token = bearer(req),
      id = await principal(token);
    res.set({
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write("retry: 2500\n\n");
    let signature = "",
      running = false,
      count = 0;
    const pull = async () => {
      if (running || res.destroyed) return;
      running = true;
      try {
        if (++count % 10 === 0) await principal(token);
        const u = await one(
          database(),
          sql`select version from users where id=${id}`,
        );
        const orders = await rows(
          database(),
          sql`select id order_id,status from orders where owner=${id} order by created_at desc limit 5`,
        );
        const s = JSON.stringify({ version: u.version, orders });
        if (s !== signature) {
          res.write("data: " + s + "\n\n");
          signature = s;
        } else if (count % 10 === 0) res.write(": keepalive\n\n");
      } catch {
        res.end();
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void pull(), 1500);
    res.on("close", () => clearInterval(timer));
    await pull();
  });
  app.use(express.static(resolve("dist")));
  app.get("/", (_req, res) => res.sendFile(resolve("dist/index.html")));
  app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const err = fail(e);
    if (err.status === 500)
      console.error("Request failed:", e instanceof Error ? e.name : "unknown");
    res.status(err.status).json({ code: err.code, message: err.message });
  });
  const server = await new Promise<ReturnType<typeof app.listen>>((ok, bad) => {
    const s = app.listen(port, process.env.BIND_HOST ?? "0.0.0.0", () => ok(s));
    s.once("error", bad);
  });
  const actualPort = (server.address() as { port: number }).port;
  let ticking = false;
  const timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      await tick();
    } catch (e) {
      console.error("Simulator tick failed");
    } finally {
      ticking = false;
    }
  }, 1000);
  return {
    port: actualPort,
    close: async () => {
      clearInterval(timer);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await closeDatabase();
    },
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  start()
    .then(({ port, close }) => {
      console.log(
        "Twiggy is running at http://localhost:" +
          port +
          " (" +
          mode() +
          " agent)",
      );
      process.once("SIGTERM", () => void close());
      process.once("SIGINT", () => void close());
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
