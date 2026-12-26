# Twiggy Genie

A food-ordering app with a shared commerce API, authenticated remote MCP tools and a streaming web assistant. The seed has 120 restaurants, 3,000 dishes and 40 sample intents across six cities. Checkout and delivery are simulated.

## Run locally

Use Node 22.13 or newer and run these commands from the repository root.

```sh
npm ci
npm run build
npm start
```

Open [Twiggy on localhost](http://localhost:3000). Try **Turn up the heat**, inspect the tool trace and cart, then use **Yes, place order**. **Orders** shows the simulator. A first guest request creates a private demo user. Sign up from **Sign in** for an account you can return to. Edit the delivery address, optional coordinates, city, diet, budget and allergies under **Preferences**.

Genie uses a deterministic local planner out of the box. It supports the supplied ordering patterns and selected Hinglish phrases; open-ended requests can require clarification. To enable Gemini, copy `.env.example` to `.env`, set `GOOGLE_GENERATIVE_AI_API_KEY`, optionally set `GEMINI_MODEL`, and restart. The default model is gemini-3.5-flash-lite. The model calls a typed planning tool through the Vercel AI SDK. The controller executes commerce actions through the HTTP MCP endpoint. The final receipt and preview use validated tool results.

The local database is embedded Postgres (PGlite), persisted in `.local/postgres`. Set `DATABASE_URL` for standard Postgres or Supabase. The service creates and seeds its tables on first start. Use a dedicated database or schema and a database role that owns the tables. Local signup uses salted scrypt password verification. Set both `SUPABASE_URL` and `SUPABASE_ANON_KEY` to use Supabase Auth instead. If Supabase email confirmation is enabled, verify the email before signing in.

## Get an evaluator token

`POST /api/eval/token` creates a **fresh user** each time. The response contains only `{"token":"..."}`. Use the token as an Authorization bearer on `/mcp`. Tokens expire after 24 hours. Accepted diets are `veg`, `jain`, `eggetarian` and `nonveg`. Amounts at the API boundary are INR.

```powershell
$base = 'http://localhost:3000'
$profile = @{ diet='veg'; allergens=@('peanut'); city='Bengaluru'; budget=500 }
$account = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body ($profile | ConvertTo-Json)
$headers = @{ Authorization = 'Bearer ' + $account.token }
Invoke-RestMethod -Method Post -Uri "$base/api/commerce/view_cart" -Headers $headers -ContentType 'application/json' -Body '{}'
```

### Connect an MCP client

Use **Streamable HTTP**, URL `http://localhost:3000/mcp` (or the deployed HTTPS URL), and header `Authorization: Bearer <token>`. In MCP Inspector, choose that transport, supply the URL and header, connect, then list tools. The following CLI discovery was verified against the running service.

```powershell
npx.cmd --yes @modelcontextprotocol/inspector --cli "$base/mcp" --transport http --header ("Authorization: Bearer "+$account.token) --method tools/list
```

| Tool | Example arguments | Behavior |
| --- | --- | --- |
| search_restaurants | `{"min_spice":4,"max_total":299.99,"max_eta":30,"allergens":["peanut"]}` | Returns open restaurants and matching dishes in the profile city. Optional query, exact restaurant name/ID, cuisine, veg, diet, price, restaurant rating, quantity and spice filters. |
| get_menu | `{"restaurant_id":"R001"}` | Lists profile-compatible menu items with original IDs, ingredients' declared allergens, price, prep and ETA. |
| add_to_cart | `{"dish_id":"D2114","quantity":1,"constraints":{"max_total":299.99,"allergens":["peanut"]}}` | Default adds quantity. Use operation `set` for absolute quantity, `remove` to delete, or `swap` with `replace_dish_id` for atomic replacement. Meal constraints persist on the cart. |
| view_cart | `{}` | Current user’s basket, version, destination, ETA and payable total. |
| preview_order | `{}` | Returns exact quote, confirmation ID, expiry and optional high-value approval URL. |
| place_order | `{"confirmation_id":"<id from preview>"}` | Consumes this user’s valid quote once. A retry returns the original order. |
| track_order | `{"order_id":"<order id>"}` | Returns the current state, snapshot and status history. |
| cancel_order | `{"order_id":"<order id>"}` | Allowed in PLACED and ACCEPTED. Cancellation is terminal. |

The same eight operations are available as JSON POSTs at `/api/commerce/<tool>`. Additional endpoints include `/api/auth/signup`, `/api/auth/login`, `/api/auth/logout`, GET/PUT `/api/profile`, GET `/api/orders`, POST `/api/chat` (NDJSON), GET `/api/events` (authenticated SSE) and GET `/health`.

For a quote over ₹2,000, complete the extra review on the returned approval URL. Eval users can sign in with **Use token** to open the same user’s preview. Confirm the displayed amount, then retry placement from the client. In Genie the first “yes” opens the second review. A new quote is required after a cart or profile edit. The default budget remains binding even if the high-value threshold is crossed.

## Verification and measured results

```sh
npm test
npm run build
npm run test:browser
npm run eval
```

The browser check uses an installed Chromium-based browser; set `BROWSER_PATH` if its executable is outside the known locations. Tests and the default evaluator start isolated in-memory databases and ephemeral HTTP servers. Build the frontend before running the browser test. Set `EVAL_DATABASE_URL` only for a dedicated eval database. The runner posts each supplied profile to the token endpoint, drives Genie's actual chat and MCP calls, then checks the cart, confirmation order and final persisted order. Feasibility is computed independently from the JSON seed.

<!-- eval-local:start -->
| Local planner, 40 supplied cases | Measured result |
| --- | ---: |
| Availability-aware task success | 40 / 40 |
| Literal expected behavior demonstrated | 36 / 40 |
| Observed constraint violations | 0 |
| Mean MCP calls per intent | 3.125 |
| Mean / p95 end-to-end latency | 71 / 131 ms |
| Model cost | $0 |
<!-- eval-local:end -->

See [per-case results, transcripts and dataset checksum](reports/eval-local.json). Latency includes verification calls and the scripted approval turn. MCP call counts cover the agent’s calls. No human think time is included. The four literal exceptions are case 5 (no paneer biryani in Pune), case 6 (“Spice House 7” is absent, so its description cannot exercise injection handling), and cases 15 and 29 (no eligible two-portion chicken biryani under the default city/profile budget). The app returned an availability response in each. Separate tests exercise an actual seeded description and a feasible expensive order.

For Gemini results, configure the model key and run `npm run eval`. The runner writes `reports/eval-gemini.json` with model ID and token usage. Optionally set `EVAL_INPUT_USD_PER_M` and `EVAL_OUTPUT_USD_PER_M` to the applicable per-million-token rates for a cost estimate. Missing rates produce a null cost. The local-mode numbers do not establish hidden-test performance. A live Gemini report is available in reports/eval-gemini.json when the suite has been run.

The suites cover all eight tools on a real SDK client, per-user isolation, closed kitchens, diet and allergens, unknown exclusions, protected quantity edits, a swap, expiry, stale previews, concurrent placement retries, second approval, cancellation and all five delivery states. The browser journey checks signup, login, guest checkout, budget enforcement, cancellation and mobile layout.

## Live Gemini verification

The selected local model is Gemini 3.5 Flash-Lite. The configured key was accepted by Google. Gemini 3.8 Flash appeared in model discovery but timed out on minimal generation requests, so Flash-Lite was selected after a successful diagnostic request. Its live browser journey passed ordering, a rejected quantity increase above budget, preview, explicit checkout approval, cancellation, signup/login and mobile layout.

The first unpaced eval surfaced request-limit responses and overly broad dish queries. The planner now separates concrete dish names from structured preferences such as diet, allergens and spice. Provider or plan-validation failures switch to the next configured planner before commerce tools execute. The chat trace identifies each switch. Explicit cuisine categories and quantities are retained even when a model omits them. Item references and “same restaurant” are resolved against the current basket.

Run npm run test:live with the key configured to reproduce the held-out conversation. It checks “Make that two portions,” a milder replacement from the same restaurant, retained peanut exclusion and explicit checkout approval. This live conversation passed after correcting reference handling.

To reproduce a paced live run in PowerShell, use the following command. The price settings estimate standard paid API cost from reported usage, including reasoning tokens. Free-tier use and actual billing can differ. [Google model pricing](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite#pricing)

```powershell
$env:EVAL_INTERVAL_MS='6500'
$env:EVAL_INPUT_USD_PER_M='0.30'
$env:EVAL_OUTPUT_USD_PER_M='2.50'
$env:EVAL_PRICING_SOURCE='https://aistudio.google.com/docs/models/gemini-3.5-flash-lite#pricing'
npm run eval
```

The latest Gemini run inspected all 57 attempted chat turns and recorded zero fallback events. Case 4 asked one clarifying question. Case 8 preserved both portions of chicken biryani through checkout. Case 26 safely declined egg fried rice for an egg-allergic user, also verified in a separate live replay. The previous report discarded the provider error, so its specific cause is unknown. Fallback events now include an HTTP status or error category when available. The four catalogue and budget exceptions described above account for the literal-score difference.

The interval is an extra pause between cases and is excluded from case latency. Normal requests still obey the provider's quota and can require a user retry.

<!-- eval-gemini:start -->
| Gemini 3.5 Flash-Lite, 40 supplied cases | Measured result |
| --- | ---: |
| Availability-aware task success | 40 / 40 |
| Literal expected behavior demonstrated | 36 / 40 |
| Observed constraint findings across inspected snapshots | 0 |
| Mean MCP calls per intent | 3.125 |
| Mean / p95 latency | 1614 / 3163 ms |
| Estimated standard API cost for this run | USD 0.0106904 |
| Estimated cost per successful task | USD 0.00026726 |
<!-- eval-gemini:end -->

## Deploy

The Dockerfile builds the web client and starts the Node service. Railway settings include a health check at `/health`. Deploy one always-on replica, set `DATABASE_URL` to a durable Postgres database, and set `PUBLIC_ORIGIN` to the service’s HTTPS origin with no trailing slash. Put provider credentials in the deployment secret store. Existing installations can also run the container with a volume for `.local/postgres` in single-process mode. The build context excludes local databases, sessions, logs and environment secrets.

For browser OAuth connectors, configure Supabase as the authorization server, register the intended client/redirects, and issue access tokens for the Twiggy MCP resource. Resource metadata is served at `/.well-known/oauth-protected-resource/mcp`. The service verifies the user via Supabase Auth and checks the MCP resource audience. Bearer authentication and Inspector discovery were exercised locally. Hosted OAuth setup and individual consumer assistants require verification with the deployed origin.

See [architecture and policy decisions](ARCHITECTURE.md) for the checkout transaction, ETA, simulator and service boundaries.


## Local brief checklist

| Brief | Local implementation and verification |
| --- | --- |
| M1–M2 | Account and profile UI, authenticated commerce routes, original seed IDs, filtered menus, cart ownership, ETA, cancellation and persistent lifecycle simulator. Covered by HTTP and browser checks. |
| M3 | Eight typed tools at /mcp. Inspector discovered all eight locally. Tests exercise quotes, expiration, edits, retries and cross-user access. |
| M4–M5 | Genie calls the same MCP endpoint. Chat tests cover references, safe edits, ambiguous requests, a preview before checkout, and separate high-value approval. The server checks profile restrictions on mutations and omits raw restaurant descriptions. |
| M6 | Reproducible 40-case evaluations and measured results above. |
| G1–G3 | Streamed tool events and receipts, reorder from the latest delivered order, and authenticated SSE status updates. |
| Bonus | Browser speech input and read-aloud, selected Hinglish requests, invitation-based group orders and suggestions based on India time. |

To try a group order, add the first dish and select **Invite friends**. Open the link in a second browser profile on the same computer for a local demo. The guest selects **View eligible dishes** and adds a dish to the host’s cart. The host sees the update, reviews a new quote and approves checkout. A link lasts one hour and the host can close it early. The displayed choices use the host restaurant, remaining budget and both sets of meal restrictions.

Public repository creation, public HTTPS deployment and hosted-client sign-in are pending until publication is requested.


### Optional backup planner

Gemini is the primary planner when its key is present. To enable the optional NVIDIA backup, set NVIDIA_API_KEY in the local .env and restart. NVIDIA_MODEL can override the default nvidia/nemotron-3.5-super-vl-120b-a12b. The hosted NVIDIA endpoint receives the meal request and minimal cart context only when selected. If available model providers fail, Genie uses the local planner. Commerce errors return directly and checkout still requires approval. The evaluator flags provider fallback as a primary-model failure.

The live browser check verified a Gemini-planned host cart, a second guest session contributing through an invite, the host cart update and revocation of the invite. Fault-injection tests exercised both fallback transitions. Live NVIDIA inference requires a configured NVIDIA key.

A Genie checkout approval applies to the immediately preceding preview. An intervening non-approval turn retires the pending quote, including a failed swap. Ask for a fresh preview and approve it to order the retained basket. The runner inspects cart and order snapshots after each attempted chat turn. Run the isolated error/fallback inspection regression with `node --import tsx tests/eval-inspection.mjs`.
