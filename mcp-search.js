const { z } = require("zod");
const { matchesDiet } = require("./cart");
const restaurants = require("./data/twiggy_genie_v1/restaurants.json");
const dishes = require("./data/twiggy_genie_v1/dishes.json");

function travelMinutes(lat, lng, restaurant) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latDifference = radians(restaurant.lat - lat);
  const lngDifference = radians(restaurant.lng - lng);
  const a = Math.sin(latDifference / 2) ** 2
    + Math.cos(radians(lat)) * Math.cos(radians(restaurant.lat))
    * Math.sin(lngDifference / 2) ** 2;
  const distanceKm = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));

  return distanceKm * 3;
}

const restaurantResult = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  estimatedEtaMinutes: z.number(),
  cheapestPrice: z.number(),
  dishCount: z.int32().positive(),
  bestDish: z.object({
  id: z.string(),
  name: z.string(),
  price: z.number(),
  spiceLevel: z.number(),
  estimatedEtaMinutes: z.number(),
}),
});

function registerSearchTool(server, user) {
  server.registerTool("search_restaurants", {
    description: "Find open restaurants with dishes matching the user's profile. Prices are in rupees and ETAs are in minutes.",
    inputSchema: {
      city: z.string().trim().min(1).optional(),
      cuisine: z.string().trim().min(1).optional(),
      min_rating: z.number().min(0).max(5).optional(),
      max_price: z.number().nonnegative().optional(),
      veg_only: z.boolean().optional(),
      min_spice: z.int32().min(1).max(5).optional(),
      max_spice: z.int32().min(1).max(5).optional(),
      max_eta_minutes: z.number().positive().optional(),
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
    },
    outputSchema: {
      count: z.int32().nonnegative(),
      etaBasis: z.enum(["provided_coordinates", "city_average"]),
      restaurants: z.array(restaurantResult),
    },
    annotations: { readOnlyHint: true },
  }, async (filters) => {
    if ((filters.lat === undefined) !== (filters.lng === undefined)) {
      return { isError: true, content: [{ type: "text", text: "Provide both lat and lng for a location-specific ETA." }] };
    }

        const city = user.city.toLowerCase();
    if (filters.city && filters.city.toLowerCase() !== city) {
      return {
        isError: true,
        content: [{
          type: "text",
          text: "Search is limited to your delivery city: " + user.city + ".",
        }],
      };
    }
    const cityRestaurants = restaurants.filter((restaurant) => restaurant.city.toLowerCase() === city);
    const etaBasis = filters.lat === undefined ? "city_average" : "provided_coordinates";
    const results = [];

    if (cityRestaurants.length > 0) {
      const lat = filters.lat ?? cityRestaurants.reduce((sum, restaurant) => sum + restaurant.lat, 0) / cityRestaurants.length;
      const lng = filters.lng ?? cityRestaurants.reduce((sum, restaurant) => sum + restaurant.lng, 0) / cityRestaurants.length;
      const priceLimit = filters.max_price ?? user.budget;
      const cuisine = filters.cuisine?.toLowerCase();

      for (const restaurant of cityRestaurants) {
        if (!restaurant.is_open || restaurant.rating < (filters.min_rating ?? 0)) continue;
        if (cuisine && restaurant.cuisine.toLowerCase() !== cuisine) continue;

        const travel = travelMinutes(lat, lng, restaurant);
        const matching = dishes.filter((dish) =>
          dish.restaurant_id === restaurant.id
          && matchesDiet(dish, user.diet)
          && !dish.allergens.some((allergen) => user.allergens.includes(allergen))
          && (!filters.veg_only || dish.veg_type === "veg")
          && dish.price <= priceLimit
          && dish.spice_level >= (filters.min_spice ?? 1)
          && dish.spice_level <= (filters.max_spice ?? 5)
          && Math.ceil(dish.prep_minutes + travel) <= (filters.max_eta_minutes ?? Infinity)
        );

        if (matching.length === 0) continue;

        matching.sort((a, b) => a.prep_minutes - b.prep_minutes || a.price - b.price);
const bestDish = matching[0];
const estimatedEtaMinutes = Math.ceil(bestDish.prep_minutes + travel);
        results.push({
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          rating: restaurant.rating,
         estimatedEtaMinutes,
bestDish: {
  id: bestDish.id,
  name: bestDish.name,
  price: bestDish.price,
  spiceLevel: bestDish.spice_level,
  estimatedEtaMinutes,
},
          cheapestPrice: Math.min(...matching.map((dish) => dish.price)),
          dishCount: matching.length,
        });
      }
    }

    results.sort((a, b) => a.estimatedEtaMinutes - b.estimatedEtaMinutes || b.rating - a.rating || a.id.localeCompare(b.id));
    const result = { count: results.length, etaBasis, restaurants: results };

    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
    };
  });
}

module.exports = registerSearchTool;
module.exports.travelMinutes = travelMinutes;
