const express = require("express");
const restaurants = require("./data/twiggy_genie_v1/restaurants.json");
const dishes = require("./data/twiggy_genie_v1/dishes.json");   

const app = express();
const port = Number(process.env.PORT ?? 3000);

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

function isNumberInRange(value, min, max) {
  return typeof value === "string" && value.trim() !== ""
    && Number(value) >= min && Number(value) <= max;
}

app.get("/api/restaurants", (req, res) => {
  const { city, cuisine, minRating, lat, lng, maxEta } = req.query;
  const wantsEta = lat !== undefined || lng !== undefined || maxEta !== undefined;

  if ([city, cuisine].some((value) => value !== undefined && typeof value !== "string")) {
    return res.status(400).json({ error: "Pass one value per filter." });
  }
  if (minRating !== undefined && !isNumberInRange(minRating, 0, 5)) {
    return res.status(400).json({ error: "minRating must be between 0 and 5." });
  }
  if (wantsEta && (!isNumberInRange(lat, -90, 90) || !isNumberInRange(lng, -180, 180))) {
    return res.status(400).json({ error: "Provide valid lat and lng for ETA." });
  }
  if (maxEta !== undefined && !isNumberInRange(maxEta, 1, Number.MAX_SAFE_INTEGER)) {
    return res.status(400).json({ error: "maxEta must be a positive number of minutes." });
  }

  const cityFilter = city?.trim().toLowerCase();
  const cuisineFilter = cuisine?.trim().toLowerCase();
  const results = [];

  for (const restaurant of restaurants) {
    if (cityFilter && restaurant.city.toLowerCase() !== cityFilter) continue;
    if (cuisineFilter && restaurant.cuisine.toLowerCase() !== cuisineFilter) continue;
    if (restaurant.rating < Number(minRating ?? 0)) continue;

    const { id, name, rating, is_open } = restaurant;
    const result = { id, name, city: restaurant.city, cuisine: restaurant.cuisine, rating, is_open };

    if (wantsEta) {
      if (!is_open) continue;

      const menu = dishes.filter((dish) => dish.restaurant_id === id);
      if (menu.length === 0) continue;

      const fastestPrep = Math.min(...menu.map((dish) => dish.prep_minutes));
      const eta = Math.ceil(fastestPrep + travelMinutes(Number(lat), Number(lng), restaurant));
      if (maxEta !== undefined && eta > Number(maxEta)) continue;

      result.estimatedEtaMinutes = eta;
    }

    results.push(result);
  }

  res.json({ count: results.length, restaurants: results });
});

app.get("/api/restaurants/:id/menu", (req, res) => {
  const restaurant = restaurants.find((item) => item.id === req.params.id);

  if (!restaurant) {
    return res.status(404).json({ error: "Restaurant not found." });
  }

  const { vegType, maxPrice } = req.query;

if (vegType !== undefined && !["veg", "egg", "nonveg"].includes(vegType)) {
  return res.status(400).json({ error: "Use veg, egg, or nonveg for vegType." });
}

const priceLimit = maxPrice === undefined ? Infinity : Number(maxPrice);

if (
  maxPrice !== undefined &&
  (typeof maxPrice !== "string" ||
    maxPrice.trim() === "" ||
    !Number.isFinite(priceLimit) ||
    priceLimit < 0)
) {
  return res.status(400).json({ error: "maxPrice must be a non-negative number." });
}

const menu = dishes.filter((dish) =>
  dish.restaurant_id === restaurant.id &&
  (vegType === undefined || dish.veg_type === vegType) &&
  dish.price <= priceLimit
);

  res.json({
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    count: menu.length,
    dishes: menu,
  });
});
app.listen(port, () => {
  console.log(`Twiggy API running at http://localhost:${port}`);
});