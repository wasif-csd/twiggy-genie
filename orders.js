const express = require("express");
const { z } = require("zod");
const { db, requireUser } = require("./auth");

const router = express.Router();
const orderIdSchema = z.uuid();

const simulatedStatus = `
  CASE
    WHEN status IN ('CANCELLED', 'DELIVERED') THEN status
    WHEN placed_at <= statement_timestamp() - INTERVAL '55 seconds' THEN 'DELIVERED'
    WHEN status = 'OUT_FOR_DELIVERY'
      OR placed_at <= statement_timestamp() - INTERVAL '35 seconds' THEN 'OUT_FOR_DELIVERY'
    WHEN status = 'PREPARING'
      OR placed_at <= statement_timestamp() - INTERVAL '20 seconds' THEN 'PREPARING'
    WHEN status = 'ACCEPTED'
      OR placed_at <= statement_timestamp() - INTERVAL '10 seconds' THEN 'ACCEPTED'
    ELSE 'PLACED'
  END
`;

const cancellationStatus = `
  CASE
    WHEN (${simulatedStatus}) IN ('PLACED', 'ACCEPTED', 'PREPARING') THEN 'CANCELLED'
    ELSE (${simulatedStatus})
  END
`;

async function updateOrder(req, res, cancel) {
  const parsed = orderIdSchema.safeParse(req.params.id);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid order ID." });
  }

  const statusExpression = cancel ? cancellationStatus : simulatedStatus;
  const { rows: [order] } = await db.query(
    `UPDATE orders SET status = ${statusExpression} WHERE id = $1 AND user_id = $2
      RETURNING id, status, cart_snapshot, placed_at`,
    [parsed.data, req.user.id],
  );

  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }
  if (cancel && order.status !== "CANCELLED") {
    return res.status(409).json({ error: "Delivery has already started.", status: order.status });
  }

  res.json({
    orderId: order.id,
    status: order.status,
    placedAt: order.placed_at,
    cart: order.cart_snapshot,
  });
}

router.get("/:id", requireUser, (req, res) => updateOrder(req, res, false));
router.post("/:id/cancel", requireUser, (req, res) => updateOrder(req, res, true));

module.exports = router;