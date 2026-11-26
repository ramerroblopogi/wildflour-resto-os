import "dotenv/config";

const toBool = (value, fallback = false) => {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
};

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const env = process.env.NODE_ENV || "development";
const isProduction = env === "production";
const isTest = env === "test";

// Managed MySQL (Aiven, TiDB Cloud, cloud providers) usually requires TLS.
// DB_SSL_CA carries the provider CA (PEM); literal \n sequences are accepted so
// the value can live on one line in a dashboard env var.
const dbSslCa = (process.env.DB_SSL_CA || "").replace(/\\n/g, "\n").trim();

const sessionSecret =
  process.env.SESSION_SECRET || "wildflour-development-only-secret-change-me";

if (isProduction && sessionSecret.length < 32) {
  throw new Error(
    "SESSION_SECRET must be at least 32 characters in production."
  );
}

export const config = {
  env,
  isProduction,
  isTest,
  port: toInt(process.env.PORT, 3000),

  db: {
    host: process.env.DB_HOST || "localhost",
    port: toInt(process.env.DB_PORT, 3306),
    name: process.env.DB_NAME || "wildflour_restaurant",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD ?? "",
    testName: process.env.DB_TEST_NAME || "wildflour_restaurant_test",
    logging: toBool(process.env.DB_LOGGING, false),
    ssl: toBool(process.env.DB_SSL, false),
    sslVerify: toBool(process.env.DB_SSL_VERIFY, true),
    sslCa: dbSslCa || null,
  },

  session: {
    name: "wildflour.sid",
    secret: sessionSecret,
    maxAgeMs: 8 * 60 * 60 * 1000,
  },

  auth: {
    maxLoginAttempts: 5,
    lockMinutes: 15,
    bcryptRounds: 12,
  },

  admin: {
    email: (process.env.ADMIN_EMAIL || "admin@wildflour.local").toLowerCase(),
    password: process.env.ADMIN_PASSWORD || "",
    name: process.env.ADMIN_NAME || "System Administrator",
  },

  reservations: {
    slotMinutes: 90,
    maxParty: 20,
    leadMinutes: 30,
    openingTime: "07:00",
    closingTime: "22:00",
    bufferMinutes: 15,
    blockPending: true,
    publicEnabled: true,
    publicRateLimit: 5,
    publicRateWindowMinutes: 15,
    lookupRateLimit: 10,
    minDurationMinutes: 30,
    maxDurationMinutes: 240,
    maxAdvanceDays: 180,
    tokenTtlDays: 30,
    maxTablesPerParty: 3,
  },

  brand: {
    restaurantName: "Wildflour Café + Bakery",
    systemName: "Resto OS",
    branch: "BGC, Taguig",
    disclaimer:
      "Wildflour Resto OS — internal restaurant operations platform. Not affiliated with or endorsed by Wildflour Hospitality Group.",
  },
};

export default config;
