const express = require("express");
const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { requireUser } = require("./auth");
const { viewCart } = require("./cart");
const registerMenuTool = require("./mcp-menu");
const registerSearchTool = require("./mcp-search");
const registerCommerceTools = require("./mcp-commerce");
const router = express.Router();
const port = process.env.PORT ?? 3000;
const allowedOrigins = new Set([
  "http://localhost:" + port,
  "http://127.0.0.1:" + port,
  process.env.APP_ORIGIN,
].filter(Boolean));

const cartItem = z.object({
  dishId: z.string(),
  name: z.string(),
  unitPrice: z.number().nonnegative(),
  quantity: z.int32().positive(),
  lineTotal: z.number().nonnegative(),
});

function createMcpServer(user, authorization) {
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" });

  server.registerTool("view_cart", {
    description: "Read the signed-in user's current cart and total in rupees.",
    inputSchema: {},
    outputSchema: { items: z.array(cartItem), total: z.number().nonnegative() },
    annotations: { readOnlyHint: true },
  }, async () => {
    const cart = 	await viewCart(user.id);
    return {
      content: [{ type: "text", text: JSON.stringify(cart) }],
      structuredContent: cart,
    };
  });
  registerMenuTool(server, user);
  registerSearchTool(server, user);
  registerCommerceTools(server, authorization, cartItem);
  return server;
}

router.use((req, res, next) => {
  const origin = req.get("Origin");
  if (origin !== undefined && !allowedOrigins.has(origin)) {
    return res.status(403).json({ error: "Origin not allowed." });
  }
  next();
});

router.use(requireUser);

router.post("/", express.json({ limit: "64kb" }), async (req, res) => {
 const server = createMcpServer(req.user, req.get("Authorization"));
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.once("close", () => {
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

router.all("/", (_req, res) => {
  res.set("Allow", "POST");
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  });
});

module.exports = router;