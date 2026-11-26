import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import { sequelize, User } from "../models/index.js";
import {
  csrfFrom,
  login,
  createTestUser,
  uniqueEmail,
} from "./helpers.js";

afterAll(async () => {
  await sequelize.close();
});

test("login page renders with a CSRF token", async () => {
  const response = await request(app).get("/login");
  expect(response.status).toBe(200);
  expect(response.text).toContain("Sign in");
  expect(response.text).toMatch(/name="_csrf" value="[a-f0-9]{64}"/);
  expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
});

test("public pages render and self-registration is disabled", async () => {
  for (const path of ["/", "/register", "/forgot-password"]) {
    const page = await request(app).get(path);
    expect(page.status).toBe(200);
  }

  const agent = request.agent(app);
  const { token } = await csrfFrom(agent, "/login");
  const response = await agent
    .post("/register")
    .type("form")
    .send({
      name: "Public Attempt",
      email: "public.attempt@test.local",
      password: "Whatever#123",
      _csrf: token,
    });

  expect(response.status).toBe(403);
  expect(response.text).toContain("Public registration is disabled");
});

test("POST /login without a CSRF token is rejected", async () => {
  const response = await request(app)
    .post("/login")
    .type("form")
    .send({ email: "someone@example.com", password: "whatever" });

  expect(response.status).toBe(403);
  expect(response.text).toContain("Access denied");
});

test("wrong password returns a generic error and no session", async () => {
  const agent = request.agent(app);
  const email = uniqueEmail("auth.wrong");
  await createTestUser({ email, password: "Correct#123" });

  const response = await login(agent, email, "WrongPassword#1");
  expect(response.status).toBe(401);
  expect(response.text).toContain("Invalid email or password.");
  expect(response.text).not.toMatch(/user not found|incorrect password/i);

  const dashboard = await agent.get("/dashboard");
  expect(dashboard.status).toBe(302);
  expect(dashboard.headers.location).toBe("/login");
});

test("administrator can sign in, rotate the session and reach the dashboard", async () => {
  expect(config.admin.password).toBeTruthy();

  const agent = request.agent(app);
  const initial = await agent.get("/login");
  const initialCookie = (initial.headers["set-cookie"] || []).join(";");

  const response = await login(agent, config.admin.email, config.admin.password);
  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/dashboard");

  const rotatedCookie = (response.headers["set-cookie"] || []).join(";");
  expect(rotatedCookie).toBeTruthy();
  expect(rotatedCookie).not.toBe(initialCookie);

  const dashboard = await agent.get("/dashboard");
  expect(dashboard.status).toBe(200);
  expect(dashboard.text).toContain("Your access");
  expect(dashboard.text).toContain("System health");
  expect(dashboard.text).toContain("Business summary");

  const audit = await sequelize.query(
    "SELECT action FROM audit_logs WHERE action = 'auth.login' ORDER BY id DESC LIMIT 1"
  );
  expect(audit[0][0]?.action).toBe("auth.login");
});

test("sign-out requires POST + CSRF and destroys the session", async () => {
  const agent = request.agent(app);
  await login(agent, config.admin.email, config.admin.password);

  const { token } = await csrfFrom(agent, "/logout");
  const response = await agent
    .post("/logout")
    .type("form")
    .send({ _csrf: token });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/login");

  const dashboard = await agent.get("/dashboard");
  expect(dashboard.status).toBe(302);
  expect(dashboard.headers.location).toBe("/login");
});

test("five failed attempts lock the account even for the correct password", async () => {
  const agent = request.agent(app);
  const email = uniqueEmail("auth.lock");
  const user = await createTestUser({ email, password: "Correct#123" });

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await login(agent, email, `Wrong#${attempt}`);
    expect([401, 429]).toContain(response.status);
  }

  const locked = await User.findByPk(user.id);
  expect(locked.lockedUntil).not.toBeNull();

  const blocked = await login(agent, email, "Correct#123");
  expect(blocked.status).toBe(429);
  expect(blocked.text).toMatch(/Too many failed attempts/i);

  // Cleanup so a re-run starts fresh even without a DB rebuild.
  await locked.update({ lockedUntil: null, failedLoginCount: 0 });
});

test("an inactive account cannot sign in", async () => {
  const agent = request.agent(app);
  const email = uniqueEmail("auth.inactive");
  await createTestUser({ email, password: "Correct#123", isActive: false });

  const response = await login(agent, email, "Correct#123");
  expect(response.status).toBe(403);
  expect(response.text).toContain("Invalid email or password.");

  const dashboard = await agent.get("/dashboard");
  expect(dashboard.status).toBe(302);
});
