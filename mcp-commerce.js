const { z } = require("zod");

function toolResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function toolError(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function registerCommerceTools(server, authorization, cartItem) {
  const cartFields = {
    items: z.array(cartItem),
    total: z.number().nonnegative(),
  };
  const budgetFields = {
    overBudget: z.boolean(),
    requiresExtraConfirmation: z.boolean(),
  };
  const orderFields = {
    orderId: z.uuid(),
    status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
    placedAt: z.iso.datetime(),
    cart: z.object(cartFields),
  };

  async function callApi(path, method = "GET", body) {
    const headers = { Authorization: authorization };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    try {
      const port = process.env.PORT ?? 3000;
      const response = await fetch("http://127.0.0.1:" + port + "/api" + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();

      if (response.status === 409 && data.code === "EXTRA_CONFIRMATION_REQUIRED") {
        return toolResult({
          status: data.code,
          total: data.total,
          budget: data.budget,
          extraConfirmationId: data.extraConfirmationId,
        });
      }
      if (!response.ok) {
        return toolError(data.error ?? "Commerce request failed.");
      }

      return toolResult(data);
    } catch {
      return toolError("Commerce API is currently unavailable.");
    }
  }

  server.registerTool("add_to_cart", {
    description: "Set the quantity for a dish. Use zero to remove it. Diet and allergens are enforced.",
    inputSchema: { dish_id: z.string().min(1), quantity: z.int32().nonnegative().default(1) },
    outputSchema: { ...cartFields, ...budgetFields, budget: z.int32().positive() },
    annotations: { idempotentHint: true },
   }, ({ dish_id, quantity }) => {
    const ids = new Set(
      (dish_id.match(/\bD\d{4}\b/gi) ?? []).map((id) => id.toUpperCase())
    );

    if (ids.size !== 1) {
      return toolError("Provide one dish ID, for example D0226.");
    }

    const [dishId] = ids;
    return callApi("/cart/items", "POST", { dishId, quantity });
  });

  server.registerTool("preview_order", {
    description: "Preview the current cart and get a five-minute confirmation ID.",
    inputSchema: {},
    outputSchema: {
      confirmationId: z.uuid(),
      expiresAt: z.iso.datetime(),
      cart: z.object(cartFields),
      ...budgetFields,
    },
  }, () => callApi("/cart/preview", "POST"));

  server.registerTool("place_order", {
    description: "Place an order after user confirmation. If extra confirmation is required, ask the user again before retrying with the additional ID.",
    inputSchema: { confirmation_id: z.uuid(), extra_confirmation_id: z.uuid().optional() },
    outputSchema: {
      status: z.enum(["PLACED", "EXTRA_CONFIRMATION_REQUIRED"]),
      orderId: orderFields.orderId.optional(),
      placedAt: orderFields.placedAt.optional(),
      cart: orderFields.cart.optional(),
      extraConfirmationId: z.uuid().optional(),
      budget: z.int32().positive().optional(),
      total: z.number().nonnegative().optional(),
    },
    annotations: { destructiveHint: true },
  }, ({ confirmation_id, extra_confirmation_id }) => callApi("/cart/place", "POST", {
    confirmationId: confirmation_id,
    extraConfirmationId: extra_confirmation_id,
  }));

  server.registerTool("track_order", {
    description: "Read the latest simulated status of one of your orders.",
    inputSchema: { order_id: z.uuid() },
    outputSchema: orderFields,
  }, ({ order_id }) => callApi("/orders/" + order_id));

  server.registerTool("cancel_order", {
    description: "Cancel one of your orders before delivery has started.",
    inputSchema: { order_id: z.uuid() },
    outputSchema: orderFields,
    annotations: { destructiveHint: true, idempotentHint: true },
  }, ({ order_id }) => callApi("/orders/" + order_id + "/cancel", "POST"));
}

module.exports = registerCommerceTools;