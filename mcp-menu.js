const { z } = require("zod");
const { matchesDiet } = require("./cart");
const restaurants = require("./data/twiggy_genie_v1/restaurants.json");
const dishes = require("./data/twiggy_genie_v1/dishes.json");

const menuDish = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
});

function registerMenuTool(server, user) {
  server.registerTool("get_menu", {
    description: "Read a restaurant menu. Defaults to dishes that match the user's diet and allergens.",
    inputSchema: {
      restaurant_id: z.string().min(1),
      eligible_only: z.boolean().default(true),
      max_price: z.number().nonnegative().optional(),
    },
    outputSchema: {
      restaurantId: z.string(),
      restaurantName: z.string(),
      isOpen: z.boolean(),
      count: z.int32().nonnegative(),
      dishes: z.array(menuDish),
    },
    annotations: { readOnlyHint: true },
  }, async ({ restaurant_id, eligible_only, max_price }) => {
    const restaurant = restaurants.find(({ id }) => id === restaurant_id);
    if (!restaurant) {
      return { isError: true, content: [{ type: "text", text: "Restaurant not found." }] };
    }
    if (restaurant.city !== user.city) {
      return {
        isError: true,
        content: [{
          type: "text",
          text: "This restaurant is outside the delivery city. Search in " + user.city + " instead.",
        }],
      };
    }
    const menu = dishes.filter((dish) => {
      if (dish.restaurant_id !== restaurant.id) return false;
      if (max_price !== undefined && dish.price > max_price) return false;
      if (!eligible_only) return true;

      return matchesDiet(dish, user.diet)
        && !dish.allergens.some((allergen) => user.allergens.includes(allergen));
    });

    const result = {
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      isOpen: restaurant.is_open,
      count: menu.length,
      dishes: menu,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
    };
  });
}

module.exports = registerMenuTool;
