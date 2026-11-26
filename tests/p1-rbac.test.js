import request from "supertest";
import app from "../index.js";
import config from "../config/env.js";
import { sequelize } from "../models/index.js";
import { login, createTestUser, uniqueEmail } from "./helpers.js";

afterAll(async () => {
  await sequelize.close();
});

test("anonymous users are redirected away from protected pages", async () => {
  const dashboard = await request(app).get("/dashboard");
  expect(dashboard.status).toBe(302);
  expect(dashboard.headers.location).toBe("/login");

  const admin = await request(app).get("/admin/system");
  expect(admin.status).toBe(302);
  expect(admin.headers.location).toBe("/login");
});

test("a host is denied the administrator system page on the server", async () => {
  const agent = request.agent(app);
  const email = uniqueEmail("rbac.host");
  await createTestUser({ email, roleSlug: "host", name: "P1 Host" });

  const signIn = await login(agent, email, "Test#12345");
  expect(signIn.status).toBe(302);

  const dashboard = await agent.get("/dashboard");
  expect(dashboard.status).toBe(200);
  expect(dashboard.text).not.toContain("System health");

  const forbidden = await agent.get("/admin/system");
  expect(forbidden.status).toBe(403);
  expect(forbidden.text).toContain("Access denied");
  expect(forbidden.text).toContain("admin.view");
});

test("the administrator can open the system page", async () => {
  const agent = request.agent(app);
  const signIn = await login(agent, config.admin.email, config.admin.password);
  expect(signIn.status).toBe(302);

  const response = await agent.get("/admin/system");
  expect(response.status).toBe(200);
  expect(response.text).toContain("System health");
  expect(response.text).toContain("schema_migrations");
  expect(response.text).toContain("MySQL");
});

test("unknown routes render the branded 404 page", async () => {
  const response = await request(app).get("/this-route-does-not-exist");
  expect(response.status).toBe(404);
  expect(response.text).toContain("This page is not on the menu");
});
