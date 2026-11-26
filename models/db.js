import { Sequelize } from "sequelize";
import config from "../config/env.js";

/**
 * Single Sequelize instance for the whole application.
 * No sync() calls here: schema changes go through database/migrations only.
 */
export const dialectOptions = config.db.ssl
  ? {
      ssl: {
        // Verified by default; DB_SSL_VERIFY=false is only for databases that
        // cannot present a certificate the client can validate.
        rejectUnauthorized: config.db.sslVerify,
        ...(config.db.sslCa ? { ca: config.db.sslCa } : {}),
      },
    }
  : {};

export const sequelize = new Sequelize(
  config.db.name,
  config.db.user,
  config.db.password,
  {
    host: config.db.host,
    port: config.db.port,
    dialect: "mysql",
    dialectOptions,
    logging: config.db.logging ? (msg) => console.log(`[sql] ${msg}`) : false,
    define: {
      underscored: true,
      freezeTableName: false,
    },
    pool: { max: 10, min: 0, acquire: 30000, idle: 10000 },
  }
);

export async function assertDatabaseConnection() {
  await sequelize.authenticate();
  const [rows] = await sequelize.query("SELECT VERSION() AS version");
  return rows[0]?.version ?? "unknown";
}

export default sequelize;
