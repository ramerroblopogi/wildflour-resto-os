import bcrypt from "bcrypt";
import { User, Role } from "../models/index.js";

export async function csrfFrom(agent, path = "/login") {
  const response = await agent.get(path);
  const match = response.text.match(/name="_csrf" value="([^"]+)"/);
  if (!match) {
    throw new Error(
      `CSRF token not found on ${path} (status ${response.status})`
    );
  }
  return { token: match[1], response };
}

export async function login(agent, email, password, path = "/login") {
  const { token } = await csrfFrom(agent, path);
  return agent
    .post("/login")
    .type("form")
    .send({ email, password, _csrf: token });
}

export function uniqueEmail(prefix) {
  return `${prefix}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@test.local`;
}

export async function createTestUser({
  email,
  password = "Test#12345",
  roleSlug = "host",
  isActive = true,
  name = "Test User",
} = {}) {
  const role = await Role.findOne({ where: { slug: roleSlug } });
  if (!role) throw new Error(`Role ${roleSlug} not found in test database`);

  const hash = await bcrypt.hash(password, 10);
  return User.create({
    name,
    email,
    password: hash,
    roleId: role.id,
    isActive,
  });
}
