/**
 * P2 reservation workflow regression tests over real HTTP.
 *
 * These are automated supertest requests against the Express app, not manual
 * smoke tests. They use the disposable test database only.
 */
import request from "supertest";
import { QueryTypes } from "sequelize";
import app from "../index.js";
import config from "../config/env.js";
import {
  sequelize,
  Reservation,
  RestaurantTable,
  Guest,
  ReservationTable,
} from "../models/index.js";
import { csrfFrom, login, createTestUser, uniqueEmail } from "./helpers.js";

const RUN_DATE = "2027-05-20";
// Kept apart from RUN_DATE so the single-reservation assertions below stay exact.
const MULTI_TABLE_DATE = "2027-05-21";

let hostAgent;
let cashierAgent;
let adminAgent;
let table;
let hostEmail;
let cashierEmail;

/**
 * Raw SQL helper. Returns `[rows, metadata]` from Sequelize for both SELECT
 * and write statements, and re-throws with the driver message attached so a
 * SQL mistake is never reported as an empty error.
 */
async function rawQuery(sql, replacements = []) {
  try {
    return await sequelize.query(sql, { replacements });
  } catch (error) {
    throw new Error(
      `${error.message || error.name} :: ${error.sql || sql} :: ${
        error.original?.sqlMessage ?? "no driver message"
      }`
    );
  }
}

async function raw(sql, replacements = []) {
  const [rows] = await rawQuery(sql, replacements);
  return rows;
}

async function countOnDate() {
  const rows = await raw(
    "SELECT COUNT(*) AS total FROM reservations WHERE reservation_date = ?",
    [RUN_DATE]
  );
  return Number(rows[0].total);
}

async function cleanupDate(date = RUN_DATE) {
  const rows = await raw("SELECT id FROM reservations WHERE reservation_date = ?", [date]);
  const ids = rows.map((row) => row.id);
  if (ids.length) {
    const marks = ids.map(() => "?").join(",");
    await rawQuery(`DELETE FROM reservation_tables WHERE reservation_id IN (${marks})`, ids);
    await rawQuery(
      `DELETE FROM reservation_status_history WHERE reservation_id IN (${marks})`,
      ids
    );
    await rawQuery(
      `DELETE FROM audit_logs WHERE module = 'reservations' AND entity_id IN (${marks})`,
      ids
    );
    await rawQuery(`DELETE FROM reservations WHERE id IN (${marks})`, ids);
  }
}

beforeAll(async () => {
  [table] = await RestaurantTable.findOrCreate({
    where: { label: "P2-WF-T1" },
    defaults: {
      label: "P2-WF-T1",
      capacity: 4,
      zone: "Workflow",
      status: "available",
    },
  });

  hostEmail = uniqueEmail("p2.host");
  cashierEmail = uniqueEmail("p2.cashier");
  await createTestUser({ email: hostEmail, roleSlug: "host", name: "P2 Host" });
  await createTestUser({ email: cashierEmail, roleSlug: "cashier", name: "P2 Cashier" });

  hostAgent = request.agent(app);
  cashierAgent = request.agent(app);
  adminAgent = request.agent(app);

  await login(hostAgent, hostEmail, "Test#12345");
  await login(cashierAgent, cashierEmail, "Test#12345");
  await login(adminAgent, config.admin.email, config.admin.password);

  await cleanupDate();
});

afterAll(async () => {
  await cleanupDate();
  await sequelize.close();
});

test("staff reservation pages render for a host", async () => {
  for (const path of ["/reservations", "/reservations/new", "/reservations/calendar"]) {
    const response = await hostAgent.get(path);
    expect(response.status).toBe(200);
  }

  const formPage = await hostAgent.get("/reservations/new");
  expect(formPage.text).toMatch(/name="_csrf" value="[a-f0-9]{64}"/);
  expect(formPage.text).toContain(table.label);
});

test("a host can create a reservation for a table and it is audited", async () => {
  const { token } = await csrfFrom(hostAgent, "/reservations/new");

  const response = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Staff Booked Guest",
      guestEmail: uniqueEmail("staff.guest"),
      guestPhone: "0917 555 0100",
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "12:00",
      tableIds: [String(table.id)],
      notes: "Window seat please",
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/reservations");

  const rows = await raw(
    "SELECT id, code, status, source, party_size, reservation_time, guest_name " +
      "FROM reservations WHERE reservation_date = ?",
    [RUN_DATE]
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("confirmed");
  expect(rows[0].source).toBe("staff");
  expect(rows[0].party_size).toBe(2);
  expect(rows[0].reservation_time).toBe("12:00:00");
  expect(rows[0].guest_name).toBe("Staff Booked Guest");

  const junction = await raw(
    "SELECT table_id FROM reservation_tables WHERE reservation_id = ?",
    [rows[0].id]
  );
  expect(junction).toHaveLength(1);
  expect(junction[0].table_id).toBe(table.id);

  const audit = await raw(
    "SELECT action, module FROM audit_logs WHERE action = 'reservation_created' " +
      "AND entity_id = ?",
    [rows[0].id]
  );
  expect(audit).toHaveLength(1);
  expect(audit[0].module).toBe("reservations");

  const list = await hostAgent.get("/reservations");
  expect(list.status).toBe(200);
  expect(list.text).toContain(rows[0].code);

  const detail = await hostAgent.get(`/reservations/${rows[0].id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain(rows[0].code);
  expect(detail.text).toContain(table.label);
});

test("a second overlapping staff booking for the same table is refused, not duplicated", async () => {
  const before = await countOnDate();
  expect(before).toBe(1);

  const { token } = await csrfFrom(hostAgent, "/reservations/new");
  const response = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Overlap Attempt",
      guestEmail: uniqueEmail("overlap.guest"),
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "12:30",
      tableIds: [String(table.id)],
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/reservations/new");

  const page = await hostAgent.get("/reservations/new");
  expect(page.text).toMatch(/already booked for an overlapping time slot/i);

  expect(await countOnDate()).toBe(1);

  const duplicates = await raw(
    "SELECT rt.table_id, COUNT(*) AS total FROM reservation_tables rt " +
      "JOIN reservations r ON r.id = rt.reservation_id " +
      "WHERE r.reservation_date = ? AND r.status IN ('pending','confirmed','seated') " +
      "GROUP BY rt.table_id HAVING COUNT(*) > 1",
    [RUN_DATE]
  );
  expect(duplicates).toHaveLength(0);
});

test("a hand-picked table smaller than the party is refused instead of booked", async () => {
  const before = await countOnDate();
  const { token } = await csrfFrom(hostAgent, "/reservations/new");

  const response = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Too Many Guests",
      guestEmail: uniqueEmail("capacity.guest"),
      partySize: "9",
      reservationDate: RUN_DATE,
      reservationTime: "18:00",
      tableIds: [String(table.id)],
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/reservations/new");

  const page = await hostAgent.get("/reservations/new");
  expect(page.text).toMatch(/but this party is 9/i);

  expect(await countOnDate()).toBe(before);
});

test("a party too large for one table is seated across two chosen tables", async () => {
  const [secondTable] = await RestaurantTable.findOrCreate({
    where: { label: "P2-WF-T2" },
    defaults: {
      label: "P2-WF-T2",
      capacity: 4,
      zone: "Workflow",
      status: "available",
    },
  });
  await cleanupDate(MULTI_TABLE_DATE);
  const { token } = await csrfFrom(hostAgent, "/reservations/new");

  const response = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Two Table Party",
      guestEmail: uniqueEmail("two.table.guest"),
      partySize: "8",
      reservationDate: MULTI_TABLE_DATE,
      reservationTime: "19:00",
      tableIds: [String(table.id), String(secondTable.id)],
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/reservations");

  const rows = await raw(
    "SELECT id FROM reservations WHERE reservation_date = ? AND guest_name = ?",
    [MULTI_TABLE_DATE, "Two Table Party"]
  );
  expect(rows).toHaveLength(1);

  const links = await raw(
    "SELECT table_id FROM reservation_tables WHERE reservation_id = ?",
    [rows[0].id]
  );
  expect(links).toHaveLength(2);
  expect(await countOnDate()).toBe(1);

  await cleanupDate(MULTI_TABLE_DATE);
});

test("POST /reservations without a CSRF token is rejected", async () => {
  const before = await countOnDate();
  const response = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "No CSRF",
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "21:00",
      tableIds: [String(table.id)],
    });

  expect(response.status).toBe(403);
  expect(await countOnDate()).toBe(before);
});

test("the public booking form renders and creates a pending booking with a token", async () => {
  const form = await hostAgent.get("/reservations/public/new");
  expect(form.status).toBe(200);
  expect(form.text).toContain("Book a Table");

  const { token } = await csrfFrom(hostAgent, "/reservations/public/new");
  const guestEmail = uniqueEmail("public.guest");

  const response = await hostAgent
    .post("/reservations/public")
    .type("form")
    .send({
      fullName: "Public Guest",
      contactNumber: "0917 555 0200",
      email: guestEmail,
      partySize: "4",
      reservationDate: RUN_DATE,
      reservationTime: "21:30",
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toMatch(/^\/reservations\/public\/confirm\/\d+$/);

  const rows = await raw(
    "SELECT id, status, source, public_token_hash, public_token_expires_at " +
      "FROM reservations WHERE reservation_date = ? AND source = 'public'",
    [RUN_DATE]
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("pending");
  expect(rows[0].public_token_hash).toMatch(/^[a-f0-9]{64}$/);
  expect(rows[0].public_token_expires_at).not.toBeNull();

  const confirm = await hostAgent.get(response.headers.location);
  expect(confirm.status).toBe(200);
  expect(confirm.text).toContain("pending staff confirmation");

  const statusLookup = await hostAgent
    .post("/reservations/public/status")
    .type("form")
    .send({ tokenHash: rows[0].public_token_hash, _csrf: token });
  expect(statusLookup.status).toBe(200);
  expect(statusLookup.body.ok).toBe(true);
  expect(statusLookup.body.reservation.source).toBe("public");

  // Guest row created once, linked to the reservation.
  const guests = await raw(
    "SELECT id FROM guests WHERE email = ?",
    [guestEmail]
  );
  expect(guests).toHaveLength(1);
});

test("a conflicting public booking leaves no orphan guest record", async () => {
  const guestEmail = uniqueEmail("public.orphan");
  const guestsBefore = Number(
    (await raw("SELECT COUNT(*) AS total FROM guests"))[0].total
  );

  const { token } = await csrfFrom(hostAgent, "/reservations/public/new");
  const response = await hostAgent
    .post("/reservations/public")
    .type("form")
    .send({
      fullName: "Conflicting Public Guest",
      contactNumber: "0917 555 0300",
      email: guestEmail,
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "12:15",
      tableId: String(table.id),
      _csrf: token,
    });

  expect(response.status).toBe(302);
  expect(response.headers.location).toBe("/reservations/public/new");

  const guestsAfter = Number(
    (await raw("SELECT COUNT(*) AS total FROM guests"))[0].total
  );
  expect(guestsAfter).toBe(guestsBefore);

  const leftovers = await raw("SELECT id FROM guests WHERE email = ?", [guestEmail]);
  expect(leftovers).toHaveLength(0);
});

test("a cashier with view-only reservation rights is blocked from booking", async () => {
  const list = await cashierAgent.get("/reservations");
  expect(list.status).toBe(200);

  const form = await cashierAgent.get("/reservations/new");
  expect(form.status).toBe(403);
  expect(form.text).toContain("reservations");

  const before = await countOnDate();
  const { token } = await csrfFrom(hostAgent, "/reservations/new");
  const response = await cashierAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Cashier Attempt",
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "22:00",
      tableIds: [String(table.id)],
      _csrf: token,
    });

  expect(response.status).toBe(403);
  expect(await countOnDate()).toBe(before);
});

test("cancelling a reservation records the transition and audit trail", async () => {
  const rows = await raw(
    "SELECT id, code FROM reservations WHERE reservation_date = ? AND source = 'staff'",
    [RUN_DATE]
  );
  expect(rows).toHaveLength(1);
  const reservationId = rows[0].id;

  const { token } = await csrfFrom(hostAgent, `/reservations/${reservationId}`);
  const response = await hostAgent
    .post(`/reservations/${reservationId}/cancel`)
    .type("form")
    .send({ _csrf: token, reason: "Guest called to cancel" });

  expect(response.status).toBe(302);

  const reservation = await Reservation.findByPk(reservationId);
  expect(reservation.status).toBe("cancelled");
  expect(reservation.cancelReason).toBe("Guest called to cancel");

  const history = await raw(
    "SELECT from_status, to_status, reason FROM reservation_status_history " +
      "WHERE reservation_id = ? ORDER BY id DESC",
    [reservationId]
  );
  expect(history[0].from_status).toBe("confirmed");
  expect(history[0].to_status).toBe("cancelled");

  const audit = await raw(
    "SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'reservation_status_transition' " +
      "AND entity_id = ?",
    [reservationId]
  );
  expect(Number(audit[0].total)).toBe(1);

  // Cancelled bookings release the slot: the same table is bookable again.
  const { token: bookingToken } = await csrfFrom(hostAgent, "/reservations/new");
  const rebook = await hostAgent
    .post("/reservations")
    .type("form")
    .send({
      guestName: "Rebooked Guest",
      guestEmail: uniqueEmail("rebook.guest"),
      partySize: "2",
      reservationDate: RUN_DATE,
      reservationTime: "12:00",
      tableIds: [String(table.id)],
      _csrf: bookingToken,
    });

  expect(rebook.status).toBe(302);
  expect(rebook.headers.location).toBe("/reservations");

  const active = await raw(
    "SELECT COUNT(*) AS total FROM reservations WHERE reservation_date = ? " +
      "AND status IN ('pending','confirmed','seated')",
    [RUN_DATE]
  );
  expect(Number(active[0].total)).toBe(2); // public pending + rebooked staff
});

test("the database remains internally consistent after the workflow run", async () => {
  const orphanJunctions = await raw(
    "SELECT COUNT(*) AS total FROM reservation_tables rt " +
      "LEFT JOIN reservations r ON r.id = rt.reservation_id WHERE r.id IS NULL"
  );
  expect(Number(orphanJunctions[0].total)).toBe(0);

  const orphanReservations = await raw(
    "SELECT COUNT(*) AS total FROM reservations r " +
      "LEFT JOIN guests g ON g.id = r.guest_id " +
      "WHERE r.guest_id IS NOT NULL AND g.id IS NULL"
  );
  expect(Number(orphanReservations[0].total)).toBe(0);

  const orphanHistory = await raw(
    "SELECT COUNT(*) AS total FROM reservation_status_history h " +
      "LEFT JOIN reservations r ON r.id = h.reservation_id WHERE r.id IS NULL"
  );
  expect(Number(orphanHistory[0].total)).toBe(0);

  const missingJunction = await raw(
    "SELECT COUNT(*) AS total FROM reservations r " +
      "LEFT JOIN reservation_tables rt ON rt.reservation_id = r.id " +
      "WHERE rt.id IS NULL"
  );
  expect(Number(missingJunction[0].total)).toBe(0);

  // Snapshot helper so unused-model warnings never hide a real failure.
  expect(await Guest.count()).toBeGreaterThan(0);
  expect(await ReservationTable.count()).toBeGreaterThan(0);
});
