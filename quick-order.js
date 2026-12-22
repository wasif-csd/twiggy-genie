"use strict";

function parseDelegatedOrder(message, user) {
  const prefix = /^(?:please\s+)?(?:order|get me)\s+/i;
  if (!prefix.test(message)) return null;

  let request = message.toLowerCase().replace(prefix, "").replace(/[,.!?]/g, " ");
  const filters = {};

  const eta = request.match(/\b(?:that\s+)?(?:arrives?\s+|delivers?\s+)?(?:within|in|under)\s+(\d+)\s*(?:minutes?|mins?)\b/);
  if (eta) {
    filters.max_eta_minutes = Number(eta[1]);
    if (filters.max_eta_minutes < 1) return null;
    request = request.replace(eta[0], " ");
  }

  const budget = request.match(/\b(under|below|up to)\s+(?:₹|rs\s*)?(\d+)\b/);
  if (budget) {
    filters.max_price = Number(budget[2]);
    if (budget[1] !== "up to") {
      filters.max_price = Math.max(0, filters.max_price - 0.01);
    }
    request = request.replace(budget[0], " ");
  }

  const peanuts = /\b(?:no|without)\s+peanuts?\b/;
  if (peanuts.test(request)) {
    if (!user.allergens.includes("peanut")) return null;
    request = request.replace(peanuts, " ");
  }

  const vegetarian = /\b(?:(?:i am|i'm)\s+)?(?:vegetarian|veg)\b/;
  if (vegetarian.test(request)) {
    filters.veg_only = true;
    request = request.replace(vegetarian, " ");
  }

  if (/\bjain\b/.test(request)) {
    if (user.diet !== "jain") return null;
    request = request.replace(/\bjain\b/, " ");
  }

  if (/\bspicy\b/.test(request)) {
    filters.min_spice = 3;
    request = request.replace(/\bspicy\b/, " ");
  }

  if (/\blight\b/.test(request)) {
    filters.cuisine = "Healthy";
    request = request.replace(/\blight\b/, " ");
  }

  request = request.trim().replace(/\s+/g, " ");
  return /^(?:(?:a|one|some)\s+)?(?:something|food|meal|lunch|dinner|breakfast|snack)$/.test(request)
    && Object.keys(filters).length ? filters : null;
}

async function runTool(client, send, name, args = {}) {
  send("tool", { name, state: "running", args });
  const result = await client.callTool({ name, arguments: args });
  const failed = result.isError || !result.structuredContent;

  send("tool", { name, state: failed ? "error" : "done" });

  if (failed) {
    return {
      error: result.content?.map(({ text }) => text ?? "").join(" ")
        || "The tool could not complete the request.",
    };
  }

  return result.structuredContent;
}

async function prepareDelegatedOrder(client, user, message, send) {
  const filters = parseDelegatedOrder(message, user);
  if (!filters) return null;

  const current = await runTool(client, send, "view_cart");
  if (current.error) return current;
  if (current.items.length) {
    return { error: "Your cart already has items. Should I preview that cart or change it first?" };
  }

  const search = await runTool(client, send, "search_restaurants", filters);
  if (search.error) return search;

  const dish = search.restaurants.find((restaurant) => restaurant.bestDish)?.bestDish;
  if (!dish) {
    return { error: "I couldn't find a matching dish. Which preference would you like to change?" };
  }

  const added = await runTool(client, send, "add_to_cart", { dish_id: dish.id, quantity: 1 });
  if (added.error) return added;

  return runTool(client, send, "preview_order");
}

module.exports = prepareDelegatedOrder;