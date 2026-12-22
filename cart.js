const express = require("express");
const { db, requireUser } = require("./auth");
const dishes = require("./data/twiggy_genie_v1/dishes.json");

const router = express.Router();
const dishById = new Map(dishes.map((dish) => [dish.id, dish]));

async function viewCart(userId, connection = db) {
  const { rows } = await connection.query(
    "SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY dish_id",
    [userId],
  );

  const items = rows.map(({ dish_id, quantity }) => {
    const dish = dishById.get(dish_id);

    return {
      dishId: dish.id,
      name: dish.name,
      unitPrice: dish.price,
      quantity,
      lineTotal: dish.price * quantity,
    };
  });

  const total = items.reduce((sum, item) => sum + item.lineTotal, 0);
  return { items, total };
}

router.get("/", requireUser, async (req, res) => {
  res.json(await viewCart(req.user.id));
});

const { z } = require("zod");
const restaurants = require("./data/twiggy_genie_v1/restaurants.json");
const restaurantById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));

const cartItemSchema = z.object({
  dishId: z.string().trim().min(1),
  quantity: z.int32().nonnegative(),
});

function matchesDiet(dish, diet) {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly === true;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
    default:
      return false;
  }
}

router.post("/items", requireUser, express.json({ limit: "8kb" }), async (req, res) => {
  const parsed = cartItemSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Provide a dishId and whole-number quantity of 0 or more." });
  }

  const { dishId, quantity } = parsed.data;
  const user = req.user;

  if (quantity === 0) {
    await db.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
  } else {
    const dish = dishById.get(dishId);
    if (!dish) {
      return res.status(404).json({ error: "Dish not found." });
    }

    const restaurant = restaurantById.get(dish.restaurant_id);
    if (!restaurant || restaurant.city !== user.city) {
      return res.status(403).json({ error: "Dish unavailable in your city." });
    }
    if (!restaurant.is_open) {
      return res.status(409).json({ error: "Restaurant is closed." });
    }
    if (!matchesDiet(dish, user.diet)) {
      return res.status(403).json({ error: "Dish conflicts with your diet." });
    }
    if (dish.allergens.some((allergen) => user.allergens.includes(allergen))) {
      return res.status(403).json({ error: "Dish contains an allergen from your profile." });
    }

    await db.query(
      "INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3) "
      + "ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity",
      [user.id, dishId, quantity],
    );
  }

  const cart = await viewCart(user.id);
  res.json({
    ...cart,
    budget: user.budget,
    overBudget: cart.total > user.budget,
    requiresExtraConfirmation: cart.total > 2000,
  });
});

const { randomUUID } = require("node:crypto");

router.post("/preview", requireUser, async (req, res) => {
  const user = req.user;
  const cart = await viewCart(user.id);

  if (cart.items.length === 0) {
    return res.status(409).json({ error: "Cart is empty." });
  }

  const confirmationId = randomUUID();
  const { rows } = await db.query(
    "INSERT INTO order_previews (id, user_id, cart_snapshot, expires_at) "
    + "VALUES ($1, $2, $3, NOW() + INTERVAL '5 minutes') RETURNING expires_at",
    [confirmationId, user.id, JSON.stringify(cart)],
  );

  res.status(201).json({
    confirmationId,
    expiresAt: rows[0].expires_at,
    cart,
    overBudget: cart.total > user.budget,
    requiresExtraConfirmation: cart.total > 2000,
  });
});

const placeSchema = z.object({
  confirmationId: z.uuid(),
  extraConfirmationId: z.uuid().optional(),
});

router.post("/place", requireUser, express.json({ limit: "8kb" }), async (req, res) => {
  const parsed = placeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Provide a valid confirmationId." });
  }

  const { confirmationId, extraConfirmationId } = parsed.data;
  const user = req.user;
  const client = await db.connect();

  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    const cart = await viewCart(user.id, client);
    const snapshot = JSON.stringify(cart);

    const { rows: [preview] } = await client.query(
      "SELECT extra_confirmation_id FROM order_previews "
      + "WHERE id = $1 AND user_id = $2 AND cart_snapshot = $3::jsonb "
      + "AND expires_at > clock_timestamp() FOR UPDATE",
      [confirmationId, user.id, snapshot],
    );

    if (!preview) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Preview expired, was used, or does not match. Preview again." });
    }

    const blockedItem = cart.items.find(({ dishId }) => {
      const dish = dishById.get(dishId);
      const restaurant = restaurantById.get(dish.restaurant_id);
      return !restaurant?.is_open || restaurant.city !== user.city
        || !matchesDiet(dish, user.diet)
        || dish.allergens.some((allergen) => user.allergens.includes(allergen));
    });

    if (blockedItem) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "A cart item is no longer eligible." });
    }

    const needsExtra = cart.total > 2000 || cart.total > user.budget;
    if (needsExtra && (!preview.extra_confirmation_id || extraConfirmationId !== preview.extra_confirmation_id)) {
      const nextId = preview.extra_confirmation_id ?? randomUUID();
      await client.query("UPDATE order_previews SET extra_confirmation_id = $1 WHERE id = $2", [nextId, confirmationId]);
      await client.query("COMMIT");
      return res.status(409).json({
        code: "EXTRA_CONFIRMATION_REQUIRED",
        total: cart.total,
        budget: user.budget,
        extraConfirmationId: nextId,
      });
    }

    const consumed = await client.query(
      "DELETE FROM order_previews WHERE id = $1 AND expires_at > clock_timestamp() RETURNING id",
      [confirmationId],
    );
    if (consumed.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Preview expired. Preview again." });
    }

    const { rows: [order] } = await client.query(
      "INSERT INTO orders (id, user_id, cart_snapshot) VALUES ($1, $2, $3) "
      + "RETURNING id, status, placed_at",
      [randomUUID(), user.id, snapshot],
    );
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await client.query("COMMIT");

    res.status(201).json({ orderId: order.id, status: order.status, placedAt: order.placed_at, cart });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "40001" || error.code === "40P01") {
      return res.status(409).json({ error: "Cart changed. Preview again." });
    }
    throw error;
  } finally {
    client.release();
  }
});

module.exports = router;
module.exports.viewCart = viewCart;
module.exports.matchesDiet = matchesDiet;
