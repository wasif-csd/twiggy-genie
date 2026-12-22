const express = require("express");
const { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { Pool } = require("pg");
const { rateLimit } = require("express-rate-limit");
const { z } = require("zod");
const restaurants = require("./data/twiggy_genie_v1/restaurants.json");

const router = express.Router();
const hashPassword = promisify(scrypt);
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const db = new Pool({ connectionString: process.env.DATABASE_URL });
const cities = new Map(restaurants.map(({ city }) => [city.toLowerCase(), city]));
const signupLimit = rateLimit({ windowMs: 60_000, limit: 10 });

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(128),
  city: z.string().trim().min(1),
  address: z.string().trim().min(1).max(300),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.enum(["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"])).default([]),
  budget: z.int32().positive().default(500),
});

router.post("/signup", signupLimit, express.json({ limit: "16kb" }), async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    return res.status(400).json({ error: "Invalid signup details.", fields });
  }

  const { email, password, city, address, diet, allergens, budget } = parsed.data;
  const supportedCity = cities.get(city.toLowerCase());
  if (!supportedCity) {
    return res.status(400).json({ error: "Unsupported city." });
  }

  const salt = randomBytes(16).toString("hex");
const key = await hashPassword(password, salt, 64, passwordOptions);
  const passwordHash = ["scrypt-v1", salt, key.toString("hex")].join(":");

  const { rows } = await db.query(
    "INSERT INTO users (id, email, password_hash, address, city, diet, allergens, budget) "
    + "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (email) DO NOTHING "
    + "RETURNING id, email, city, address, diet, allergens, budget",
    [randomUUID(), email, passwordHash, address, supportedCity, diet, [...new Set(allergens)], budget],
  );

  if (rows.length === 0) {
    return res.status(409).json({ error: "Email already registered." });
  }

  res.status(201).json({ user: rows[0] });
});

const loginSchema = signupSchema.pick({ email: true, password: true });
const loginLimit = rateLimit({ windowMs: 60_000, limit: 10 });
const dummyPasswordHash = ["scrypt-v1", randomBytes(16).toString("hex"), "0".repeat(128)].join(":");

function tokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function createSession(userId, connection = db) {
  const token = randomBytes(32).toString("base64url");
  const { rows } = await connection.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) "
    + "VALUES ($1, $2, NOW() + INTERVAL '24 hours') RETURNING expires_at",
    [tokenDigest(token), userId],
  );

  return { token, expiresAt: rows[0].expires_at };
}

router.post("/login", loginLimit, express.json({ limit: "16kb" }), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Provide a valid email and password." });
  }

  const { email, password } = parsed.data;
  const { rows } = await db.query(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email],
  );
  const user = rows[0];
  const [, salt, expectedHex] = (user?.password_hash ?? dummyPasswordHash).split(":");
  const actual = await hashPassword(password, salt, 64, passwordOptions);
  const expected = Buffer.from(expectedHex, "hex");
  const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

  if (!user || !matches) {
    return res.status(401).json({ error: "Invalid email or password." });
  }

  res.set("Cache-Control", "no-store");
  res.json(await createSession(user.id));
});
async function requireUser(req, res, next) {
  const authorization = req.get("authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);

  res.set("Cache-Control", "no-store");

  if (!match) {
    res.set("WWW-Authenticate", 'Bearer realm="twiggy"');
    return res.status(401).json({ error: "Sign in to continue." });
  }

  const { rows } = await db.query(
    "SELECT u.id, u.email, u.city, u.address, u.diet, u.allergens, u.budget "
    + "FROM sessions s JOIN users u ON u.id = s.user_id "
    + "WHERE s.token_hash = $1 AND s.expires_at > NOW()",
    [tokenDigest(match[1])],
  );

  if (rows.length === 0) {
    res.set("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"');
    return res.status(401).json({ error: "Session is invalid or expired." });
  }

  req.user = rows[0];
  next();
}

router.get("/me", requireUser, (req, res) => {
  res.json({ user: req.user });
});

const evalRouter = express.Router();
const evalProfile = signupSchema.pick({ city: true, diet: true, allergens: true, budget: true });
const evalTokenLimit = rateLimit({ windowMs: 60_000, limit: 120 });

evalRouter.post("/token", evalTokenLimit, express.json({ limit: "16kb" }), async (req, res) => {
  const parsed = evalProfile.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid evaluation profile." });
  }

  const { city, diet, allergens, budget } = parsed.data;
  const supportedCity = cities.get(city.toLowerCase());
  if (!supportedCity) {
    return res.status(400).json({ error: "Unsupported city." });
  }

  const userId = randomUUID();
  const client = await db.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO users (id, city, diet, allergens, budget) VALUES ($1, $2, $3, $4, $5)",
      [userId, supportedCity, diet, [...new Set(allergens)], budget],
    );
    const { token } = await createSession(userId, client);
    await client.query("COMMIT");

    res.set("Cache-Control", "no-store");
    res.json({ token });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

module.exports = router;
module.exports.evalRouter = evalRouter;
module.exports.db = db;
module.exports.requireUser = requireUser;