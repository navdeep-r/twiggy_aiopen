# Architecture

## Request paths

```mermaid
flowchart LR
    UI[React web app] --> Chat[Genie chat controller]
    Chat -->|Streamable HTTP + user bearer| MCP[MCP server]
    External[External assistant or Inspector] --> MCP
    UI --> REST[Commerce REST routes]
    MCP --> Domain[User-scoped commerce operations]
    REST --> Domain
    Domain --> DB[(Postgres)]
    Worker[Order simulator] --> DB
    DB --> Events[Authenticated SSE snapshots]
    Events --> UI
```

One Express application hosts all three interfaces. The browser’s cart controls use REST, while the Genie controller connects to the actual MCP endpoint over loopback HTTP with the active user's token. Both paths enter the same schema validator and transaction. The Gemini planner sees the latest user message and minimal cart context. It has no credentials or direct database access. The local planner uses the same controller and tools. The tool trace includes name, outcome and measured duration; the UI renders structured basket and preview data.

## Persistence and ownership

Drizzle executes parametrized SQL against a pg pool or PGlite. The SQL schema is in `server/schema.sql`. Each dish references a restaurant and keeps the original seed ID. User rows hold the profile, cart version, meal constraints and current dialogue references. Cart lines have a composite owner/dish primary key. Preview rows bind owner, version, quote, expiry and high-value approval. Order snapshots retain the purchased lines and prices. A unique preview foreign key prevents duplicate orders. Order events retain the committed lifecycle.

The service derives the owner from an authenticated session or bearer on every operation. All private queries constrain ownership. Tables have row-level security enabled with no public policies; run the service with their owner role and keep the database credentials server-side. Browser sessions use HTTP-only, same-site cookies. Eval tokens are opaque, expiring and indexed by their digest. A profile update increments the cart version, invalidating any earlier quote.

## Eligibility and search

The seed importer reads only declared structured fields. The restaurant table does not store descriptions. The search response contains the dishes that actually satisfy the combined price, spice, ETA, diet and allergen predicates. Opening state follows the seed’s reproducible `is_open` flag. Hours are displayed as catalogue metadata. Exact name/ID matching is used for requested restaurants. Dish queries use case-insensitive lexical matching.

| Diet | Eligible dishes |
| --- | --- |
| veg | veg |
| jain | veg and Jain-friendly |
| eggetarian | veg or egg |
| nonveg | all seed diet types |

Profile exclusions and meal-specific exclusions accumulate. Price and time limits remain binding across turns. A swap can replace an explicit spice preference, and the whole cart must still validate. Search returns a bounded number of restaurants and representative matching dishes. Menu retrieval exposes the compatible menu for a selected restaurant. All safety claims concern the seed’s declared allergen fields.

Delivery time is the dish's prep minutes plus rounded-up travel minutes from the restaurant to the destination using great-circle distance and a simulated 20 km/h speed. Within a single-restaurant basket, the longest prep time determines preparation and there is one travel leg. City-only profiles use median seed coordinates for that city. Profiles can provide a text address and explicit coordinates; text-only addresses use the city reference estimate. Seed menu prices are integral rupees. The simulator adds no delivery fee or tax. An explicit “under ₹300” cap becomes ₹299.99 at the tool boundary.

## Checkout and concurrency

1. Lock the owning user row for a cart operation. Apply edit and policy checks in the same transaction. A rejected mutation rolls back including a removed swap source.
2. Preview the validated basket and write an opaque ID and five-minute expiry. Return exactly the quantity, total, destination and ETA for review.
3. Genie accepts an explicit subsequent approval. A normal external MCP client presents the preview and obtains its user's consent. A server can verify the quote binding; it depends on the external host for the human interaction.
4. For totals above ₹2,000, require another authenticated, amount-specific web approval. The eight MCP tools cannot record this event themselves. This is an application approval flow for simulated orders, not identity attestation of a physical user.
5. Lock the user and preview, recheck current policy and version, consume the quote via the unique order link, insert PLACED, clear the cart and advance its version in one transaction. A same-owner retry of a committed quote returns the existing order. Failure leaves the basket available for editing.

The profile budget is a hard ceiling until the user explicitly edits it in Preferences. It cannot be raised by a model tool. The high-value threshold is independent. Confirmation and approval IDs are owner-bound.

## Tracking and recovery

The simulator polls due transitions every second. A committed order advances through PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED at twelve simulated seconds per stage. The worker locks due rows, records the next state and appends an event atomically. Due times are persisted and overdue orders catch up on restart. Concurrent cancellation uses the same order lock and is accepted only through ACCEPTED.

The browser receives the current user's order statuses and cart revision over SSE. A reconnect sends a fresh snapshot, including updates made through external MCP clients. The complete order history remains available from track_order. Frontend speech recognition and read-aloud are optional browser capabilities. A spoken request appears in the composer for review. Preference memory can add the first item from the latest delivered order after checking it against the current profile.

## Deployment boundary

The recommended deployment is one service replica backed by Postgres, with server-side model credentials. Conversation turns are serialized per user in the service process; multi-replica chat would need distributed turn locking. Database-level ownership and checkout transactions are independent of this process lock. The full HTTP checkout suite also passed using the node-postgres driver against a standalone PostgreSQL 19.0 server. Hosted Supabase Auth, external OAuth clients, Gemini billing and public network availability need deployment-specific verification. Group invitations use an expiring UUID stored on the host user. Guest contributions lock the host cart, require its current version, and pass the same budget, diet, allergen and single-restaurant checks as other edits. Contributions carry guest diet and exclusions forward with the basket. A contributor receives dish options at the host restaurant without access to the delivery address, full cart, confirmation IDs or orders. Clearing the basket, checking out, changing the host profile or closing the link invalidates the invitation.
