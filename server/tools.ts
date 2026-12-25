import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Request, Response } from "express";
import { database, lockUser, type Query } from "./db";
import {
  cart,
  search,
  menu,
  changeCart,
  preview,
  place,
  track,
  cancel,
} from "./commerce";
import {
  searchSchema,
  addSchema,
  restaurantSchema,
  dishSchema,
  cartSchema,
  orderSchema,
  quoteSchema,
  orderId,
  Fault,
} from "./schema";
type State = Awaited<ReturnType<typeof lockUser>>;
function define<I extends z.AnyZodObject, O extends z.AnyZodObject>(
  description: string,
  input: I,
  output: O,
  run: (tx: Query, id: string, u: State, a: z.infer<I>) => Promise<unknown>,
) {
  return { description, input, output, run };
}
export const operations = {
  search_restaurants: define(
    "Find open restaurants in the profile city with matching eligible dishes. All prices in INR.",
    searchSchema,
    z.object({ restaurants: z.array(restaurantSchema) }),
    (t, id, u, a) => search(t, u.profile, a, u.limits),
  ),
  get_menu: define(
    "List dietary-compatible menu items for a restaurant in the profile city.",
    z.object({ restaurant_id: z.string() }),
    z.object({ restaurant_id: z.string(), dishes: z.array(dishSchema) }),
    (t, id, u, a) => menu(t, u.profile, a.restaurant_id),
  ),
  add_to_cart: define(
    "Add a dish, set absolute quantity, remove, or atomically swap replace_dish_id for dish_id. Pass meal constraints with the first add.",
    addSchema,
    cartSchema,
    changeCart,
  ),
  view_cart: define(
    "Read your current basket, destination, total and ETA.",
    z.object({}),
    cartSchema,
    cart,
  ),
  preview_order: define(
    "Validate the cart and issue a five-minute quote. Display it and ask for approval before placing.",
    z.object({}),
    quoteSchema.extend({ approval_url: z.string().optional() }),
    async (t, id, u) => {
      const q = await preview(t, id, u);
      return {
        ...q,
        ...(q.requires_second_approval
          ? {
              approval_url:
                (process.env.PUBLIC_ORIGIN ||
                  "http://localhost:" + (process.env.PORT || 3000)) +
                "/?approve=" +
                q.confirmation_id,
            }
          : {}),
      };
    },
  ),
  place_order: define(
    "Place only after explicit approval of this preview. Above INR 2000 the user must also approve in Twiggy.",
    z.object({ confirmation_id: z.string().uuid() }),
    orderSchema,
    (t, id, u, a) => place(t, id, u, a.confirmation_id),
  ),
  track_order: define(
    "Read order progress and status history.",
    orderId,
    orderSchema,
    (t, id, u, a) => track(t, id, a.order_id),
  ),
  cancel_order: define(
    "Cancel your order while placed or accepted.",
    orderId,
    orderSchema,
    (t, id, u, a) => cancel(t, id, a.order_id),
  ),
};
export type ToolName = keyof typeof operations;
export async function invoke(name: ToolName, id: string, input: unknown) {
  const op = operations[name];
  const a = op.input.parse(input);
  return database().transaction(async (tx) => {
    const u = await lockUser(tx, id);
    const result = await op.run(tx, id, u, a as never);
    return op.output.parse(result);
  });
}
export async function handleMcp(req: Request, res: Response, id: string) {
  const server = new McpServer({ name: "twiggy-commerce", version: "1.0.0" });
  for (const name of Object.keys(operations) as ToolName[]) {
    const op = operations[name];
    server.registerTool(
      name,
      {
        description: op.description,
        inputSchema: op.input.shape,
        outputSchema: op.output.shape,
      },
      async (args: any) => {
        try {
          const result = await invoke(name, id, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (e) {
          const error =
            e instanceof Fault
              ? { code: e.code, message: e.message }
              : {
                  code: "INVALID_REQUEST",
                  message:
                    e instanceof z.ZodError
                      ? "Invalid tool arguments."
                      : "Unable to complete this action.",
                };
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(error) }],
          };
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
export async function mcpClient(token: string, base: string) {
  const client = new Client({ name: "twiggy-genie", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", base), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  return client;
}
