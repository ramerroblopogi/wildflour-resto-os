import session from "express-session";
import { Op } from "sequelize";
import { Session } from "../models/index.js";
import config from "../config/env.js";

/**
 * Minimal MySQL-backed session store (no extra dependency).
 * The `sessions` table is created by database/migrations/002-auth-hardening.js.
 */
export class SequelizeSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.defaultMaxAge = options.defaultMaxAge ?? config.session.maxAgeMs;
  }

  #expiryFor(sess) {
    const cookieExpiry = sess?.cookie?.expires;
    if (cookieExpiry) return new Date(cookieExpiry);
    return new Date(Date.now() + this.defaultMaxAge);
  }

  get(sid, callback) {
    Session.findByPk(sid)
      .then(async (row) => {
        if (!row) return callback(null, null);
        if (row.expires && new Date(row.expires).getTime() < Date.now()) {
          await row.destroy();
          return callback(null, null);
        }
        try {
          return callback(null, JSON.parse(row.data || "{}"));
        } catch {
          return callback(null, null);
        }
      })
      .catch((error) => callback(error));
  }

  set(sid, sess, callback = () => {}) {
    Session.upsert({
      sid,
      expires: this.#expiryFor(sess),
      data: JSON.stringify(sess),
    })
      .then(() => callback(null))
      .catch((error) => callback(error));
  }

  touch(sid, sess, callback = () => {}) {
    Session.update(
      { expires: this.#expiryFor(sess) },
      { where: { sid } }
    )
      .then(() => callback(null))
      .catch((error) => callback(error));
  }

  destroy(sid, callback = () => {}) {
    Session.destroy({ where: { sid } })
      .then(() => callback(null))
      .catch((error) => callback(error));
  }

  length(callback) {
    Session.count()
      .then((count) => callback(null, count))
      .catch((error) => callback(error));
  }

  clear(callback = () => {}) {
    Session.destroy({ where: {}, truncate: false })
      .then(() => callback(null))
      .catch((error) => callback(error));
  }

  async pruneExpired() {
    const deleted = await Session.destroy({
      where: { expires: { [Op.lt]: new Date() } },
    });
    return deleted;
  }
}

export default SequelizeSessionStore;
