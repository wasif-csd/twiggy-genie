# Twiggy Genie

Twiggy Genie is an India AI Open Round 2 submission for the AI Engineer Build track. It combines a food-ordering API, a remote Model Context Protocol server, and a web chat that uses the same MCP tools. Orders and delivery tracking are simulated.

- [Architecture and trade-offs](ARCHITECTURE.md)
- [25-intent baseline report](eval-results-baseline.json)
- [Challenge dataset notes](data/twiggy_genie_v1/README.md)

## Local setup

Use Node.js 24.10+ or a newer release, npm, a Postgres database such as Neon, and a Groq API key. Run these commands in PowerShell from the repository root.

```powershell
npm.cmd ci
Copy-Item .env.example .env
```

Set `DATABASE_URL` and `GROQ_API_KEY` in `.env`. The default model is `openai/gpt-oss-20b`. Apply the database schema and start the server.

```powershell
node --env-file=.env -e "const db = new (require('pg').Pool)({ connectionString: process.env.DATABASE_URL }); db.query(require('node:fs').readFileSync('schema.sql', 'utf8')).then(() => console.log('Database ready')).catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => db.end())"
node --env-file=.env server.js
```

Open [http://127.0.0.1:3000/](http://127.0.0.1:3000/).

## Demo profile
Open the [live demo](https://twiggy-genie-wztq.onrender.com) and sign in with the demo account below.

The local demo profile uses Hyderabad, a vegetarian diet, a peanut allergen and a ₹500 budget. On a fresh database, first create this demo account using the signup form and a mock delivery address.

| Field | Value |
| --- | --- |
| Email | `wasif-demo@example.test` |
| Password | `TwiggyDemo2026!` |

Try `Add one Medu Vada D0226 to my cart.` It costs ₹272. Try `Add Lemon Rice D0229 to my cart.` The peanut guard rejects it. Send `Preview my cart for checkout.` and confirm. The order card should show `PLACED`, and the cart should clear.

## MCP test token and Inspector

`POST /api/eval/token` accepts `diet`, `allergens`, `city` and `budget`. Each call creates a fresh test profile and returns a per-user bearer token.

```powershell
$body = '{"diet":"jain","allergens":["peanut"],"city":"Hyderabad","budget":500}'
$token = (Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3000/api/eval/token" -ContentType "application/json" -Body $body).token
$header = "Authorization: Bearer $token"
$mcp = "http://127.0.0.1:3000/mcp"

npx.cmd --yes @modelcontextprotocol/inspector --cli $mcp --transport http --method tools/list --header $header

npx.cmd --yes @modelcontextprotocol/inspector --cli $mcp --transport http --method tools/call --tool-name get_menu --tool-arg restaurant_id=R010 --tool-arg max_price=300 --header $header
```

The server exposes typed inputs and outputs for eight tools.

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Find restaurants with a dish matching diet, allergens, price, spice and ETA filters |
| `get_menu` | Read a menu with optional eligibility and price filters |
| `view_cart` | Read the signed-in user's cart and total |
| `add_to_cart` | Set a dish quantity or remove it with quantity zero |
| `preview_order` | Save a cart snapshot and issue a five-minute confirmation ID |
| `place_order` | Place a confirmed order or return an extra confirmation challenge |
| `track_order` | Read the current simulated delivery stage |
| `cancel_order` | Cancel an order before delivery starts |

## Evaluation

With the server running, run the first 25 supplied scenarios. Set `EVAL_DELAY_MS` to adjust the 15-second interval between scenarios when your API quota permits.

```powershell
node --env-file=.env .\scripts\eval.js http://127.0.0.1:3000 25
```

The runner creates fresh users, sends intents to Genie, parses stream events, independently checks observed dishes and cart totals against catalogue data, and writes `eval-results.json`. It submits a simulated order only after a qualifying preview and explicit confirmations.

| Baseline metric | Result |
| --- | ---: |
| Scenarios passed | 12 / 25 |
| Task success | 48% |
| Recorded constraint violations | 0 |
| Average tool calls | 1.56 |
| Average request-workflow latency | 3,380 ms |
| Cases with priced usage | 25 |
| Estimated model cost | $0.011471 total |
| Estimated cost per case | $0.000459 |

The baseline was run against the local app with GPT-OSS 20B on 22 December 2026. The cost estimate uses reported input and output token counts with [Groq's published model pricing](https://console.groq.com/docs/model/openai/gpt-oss-20b). Constraint counts cover observable cart snapshots and identifiable recommendations. The automated scorer can mark free-form replies as unverifiable when they omit catalogue IDs.

The Pune fixture requesting ten Paneer Biryanis has no matching dish in the supplied city catalogue. The report records this mismatch. Another fixture names a restaurant differently from the catalogue record, so the runner makes a follow-up request for the actual ID `R007`.

### Walkthrough example

One spicy vegetarian request stopped before preview even though a matching dish existed. Search now returns a matching dish with its own price, spice and ETA. Genie also has a server path that stages a cart and preview for recognized requests where the user delegates dish choice. The published 25-case numbers are the measured baseline. A new 25-case run is needed to quantify the effect of these changes.

## Deployment

Host the app as a single Node service. Set `HOST=0.0.0.0`, supply the database and Groq variables in the host dashboard, and set `APP_ORIGIN` to the public HTTPS origin. The host can inject `PORT`. Use `npm ci` to build and `node server.js` to start when the host supplies the environment variables directly.

Apply `schema.sql` to the target database before startup. Verify the app URL from a fresh browser session and `/mcp` using a test token. The documented baseline is local and [Live Demo](https://twiggy-genie-wztq.onrender.com).

## AI usage log

ChatGPT and Codex assisted with backend and frontend implementation, MCP integration, the evaluation runner, and debugging. The project was assembled and exercised locally through PowerShell, MCP Inspector and the browser. The README distinguishes measured app results from checks against test responses.

