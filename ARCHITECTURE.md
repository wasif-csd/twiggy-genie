# Architecture

Twiggy Genie runs as one Express process with a served web app, a streaming chat route, and an MCP endpoint. JSON fixtures supply the restaurant and dish catalogue. Neon Postgres stores users, sessions, carts, previews and orders.

```mermaid
flowchart TD
    B["Genie browser"] -->|"Streaming chat"| G["Genie agent"]
    B -->|"Sign-in and live cart"| C["Commerce API"]
    E["External MCP client"] -->|"Bearer token"| M["MCP server"]
    G -->|"MCP tools"| M
    G <-->|"Tool planning and text"| L["Groq"]
    M -->|"Protected requests"| C
    M --> D["Catalogue JSON"]
    C --> D
    C --> P["Neon Postgres"]
```

## Code map

| Component | Source | Responsibility |
| --- | --- | --- |
| Express app | `server.js` | Route mounting, REST catalogue search, static UI |
| Auth | `auth.js` | Signup, login, profile, session validation and evaluator token issuance |
| Cart and checkout | `cart.js` | Cart mutations, diet and allergen rules, user-bound previews and order placement |
| Orders | `orders.js` | Status simulator, tracking and cancellation |
| MCP | `mcp.js` and `mcp-*.js` | Streamable HTTP, typed tool contracts and reuse of protected commerce operations |
| Genie | `genie.js` and `quick-order.js` | Tool orchestration, streamed text and tool events, previews and user confirmation |
| Browser | `public/index.html` | Signup and login, chat composer, tool trace and live cart |
| Evals | `scripts/eval.js` | Dataset intents, observable outcome checks and metrics |

## Data model

| Table | Important fields | Relationship |
| --- | --- | --- |
| `users` | UUID, email, password hash, address, city, diet, allergens, budget | Owns sessions, cart items, previews and orders |
| `sessions` | Token digest, user ID, expiry | Belongs to one user |
| `cart_items` | User ID, dataset dish ID, quantity | Unique per user and dish |
| `order_previews` | UUID, user ID, cart snapshot, expiry, optional extra confirmation ID | Captures the exact cart the user reviewed |
| `orders` | UUID, user ID, cart snapshot, status, placement time | Keeps the confirmed cart and simulation start time |

Catalogue IDs retain the supplied format. A menu item points to its restaurant through `restaurant_id`.

## Server-managed checkout

1. `preview_order` saves the cart line items, quantities and prices with a scoped, expiring confirmation ID.
2. In Genie, the model can build and preview a cart. Genie executes `place_order` after a user approval message and keeps pending chat confirmations on the server.
3. The Commerce API validates the owner, expiry and current cart against the stored snapshot. It rechecks diet, allergens, city and restaurant availability before saving the order.
4. The API issues a second confirmation challenge when the total exceeds ₹2,000 or the profile budget. The checkout transaction consumes the original confirmation, creates the order and clears the cart.

Passwords are stored as salted scrypt hashes. Bearer tokens are random and the session table stores their digests. The MCP endpoint validates auth on every request and checks explicit Origin headers. Catalogue tooling uses structured fields and leaves restaurant descriptions out of its execution context.

## Delivery simulation

The simulator calculates the delivery stage from `placed_at` and updates it when the order is tracked or a cancellation is attempted. The timeline works across server restarts because the placement time is persisted.

| Time after placement | Status |
| --- | --- |
| 0 seconds | `PLACED` |
| 10 seconds | `ACCEPTED` |
| 20 seconds | `PREPARING` |
| 35 seconds | `OUT_FOR_DELIVERY` |
| 55 seconds | `DELIVERED` |

Cancellation is available before `OUT_FOR_DELIVERY` and `CANCELLED` stays terminal.

## Trade-offs

- The app uses the dataset as a read-only catalogue. Database writes cover user-owned state. Introductory restaurant search and menu endpoints remain available over REST.
- Travel estimates start from supplied coordinates when available. When coordinates are missing, MCP search uses the city's average restaurant location. Travel is estimated from straight-line distance at three minutes per kilometre plus dish prep time.
- The MCP endpoint uses stateless Streamable HTTP and request-scoped user identity. Some tools reuse Commerce API routes through the same process's loopback address.
- Genie streams chat over SSE. Browser conversation history lives in the current session, and pending chat approvals are in server memory. A restart requires a fresh preview in Genie. Durable carts and orders live in Postgres.
- The challenge uses simulated ordering. Cart and order snapshots are useful for auditing the submitted demo without relying on the model's wording.

