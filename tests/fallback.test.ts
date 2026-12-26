import test from "node:test";
import assert from "node:assert/strict";
import "dotenv/config";

test("planner failures switch providers before a single cart mutation", async (t) => {
  delete process.env.DATABASE_URL;
  process.env.TWIGGY_DATA_DIR = "memory://";
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = "mock";
  process.env.NVIDIA_API_KEY = "mock";
  const original = globalThis.fetch;
  let allowNvidia = true;
  globalThis.fetch = async (input, init) => {
    const host = new URL(input instanceof Request ? input.url : String(input))
      .hostname;
    if (host === "127.0.0.1") return original(input, init);
    if (host === "integrate.api.nvidia.com" && allowNvidia)
      return Response.json({
        id: "mock",
        created: 1,
        model: "nemotron",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "p",
                  type: "function",
                  function: {
                    name: "plan_meal",
                    arguments: JSON.stringify({
                      action: "search",
                      query: "dosa",
                    }),
                  },
                },
              ],
            },
          },
        ],
      });
    return Response.json(
      { error: { message: "Simulated provider outage" } },
      { status: 503 },
    );
  };
  const { start } = await import("../server/index");
  const srv = await start(0);
  t.after(async () => {
    globalThis.fetch = original;
    await srv.close();
  });
  const post = (route: string, body: unknown, token?: string) =>
    fetch("http://127.0.0.1:" + srv.port + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
    });
  for (const provider of ["nemotron", "local"]) {
    allowNvidia = provider === "nemotron";
    const { token } = await (
      await post("/api/eval/token", {
        diet: "veg",
        city: "Bengaluru",
        budget: 500,
      })
    ).json();
    const events = (
      await (await post("/api/chat", { message: "order a dosa for two" }, token)).text()
    )
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    assert.deepEqual(
      events.filter((e) => e.type === "fallback").map((e) => e.to),
      allowNvidia ? ["nemotron"] : ["nemotron", "local"],
    );
    assert.equal(
      events.filter(
        (e) =>
          e.type === "tool" && e.stage === "start" && e.name === "add_to_cart",
      ).length,
      1,
    );
    assert.equal(events.find((e) => e.type === "preview")?.cart.items[0].quantity, 2);
    assert.ok(events.filter((e) => e.type === "fallback").every((e) => e.reason === "HTTP 503"));
    const vague = (await (await post("/api/chat", { message: "get me something nice" }, token)).text())
      .trim().split("\n").map((line) => JSON.parse(line));
    const reply = vague.filter((e) => e.type === "text").map((e) => e.text).join(" ");
    assert.equal(reply.match(/\?/g)?.length, 1);
    assert.ok(!vague.some((e) => e.type === "preview" || e.name === "add_to_cart"));
    const cart = await (await post("/api/commerce/view_cart", {}, token)).json();
    assert.equal(cart.items.length, 1);
    assert.equal(cart.items[0].quantity, 2);
    assert.ok(!events.some((e) => e.type === "order"));
  }
});
