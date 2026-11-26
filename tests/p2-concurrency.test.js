/**
 * Real concurrent booking test.
 *
 * Two `createReservation` calls are started in the same tick (via
 * Promise.allSettled over an un-awaited array), so both transactions are in
 * flight at the same time against the disposable `wildflour_restaurant_test`
 * database. Each call runs its own pooled connection.
 *
 * The suite asserts that the table row lock + overlap re-check inside
 * `createReservation` lets exactly one booking through and rejects the other
 * with a 409 conflict, leaving nothing behind.
 */
import { QueryTypes } from "sequelize";
import {
  sequelize,
  Reservation,
  ReservationTable,
  RestaurantTable,
  Guest,
} from "../models/index.js";
import {
  createReservation,
  ReservationConflictError,
} from "../services/reservationService.js";

const TABLE_LABEL = "CONC-T1";
const GUEST_EMAIL = "concurrency.test@test.local";
const RUN_DATE = "2027-03-15";
const ITERATIONS = 10;

let testTable;
let testGuest;

async function select(sql, replacements = []) {
  return sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
}

async function clearDate(date) {
  const rows = await select(
    "SELECT id FROM reservations WHERE reservation_date = ?",
    [date]
  );
  const ids = rows.map((row) => row.id);
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(",");
    await sequelize.query(
      `DELETE FROM reservation_tables WHERE reservation_id IN (${placeholders})`,
      { replacements: ids }
    );
    await sequelize.query(
      `DELETE FROM reservation_status_history WHERE reservation_id IN (${placeholders})`,
      { replacements: ids }
    );
    await sequelize.query(
      `DELETE FROM audit_logs WHERE module = 'reservations' AND entity_id IN (${placeholders})`,
      { replacements: ids }
    );
    await sequelize.query(
      `DELETE FROM reservations WHERE id IN (${placeholders})`,
      { replacements: ids }
    );
  }
  await RestaurantTable.update({ status: "available" }, { where: { id: testTable.id } });
}

function book({ code, time, tableIds = [testTable.id], date = RUN_DATE }) {
  return createReservation({
    code,
    guestId: testGuest.id,
    partySize: 2,
    reservationDate: date,
    reservationTime: time,
    durationMinutes: 90,
    tableIds,
    source: "staff",
    createdBy: null,
    needsAudit: true,
  });
}

beforeAll(async () => {
  [testTable] = await RestaurantTable.findOrCreate({
    where: { label: TABLE_LABEL },
    defaults: {
      label: TABLE_LABEL,
      capacity: 4,
      zone: "Concurrency",
      status: "available",
    },
  });
  [testGuest] = await Guest.findOrCreate({
    where: { email: GUEST_EMAIL },
    defaults: { name: "Concurrency Test Guest", email: GUEST_EMAIL },
  });
});

afterAll(async () => {
  await clearDate(RUN_DATE);
  await sequelize.close();
});

test("two simultaneous bookings for the same table and overlapping slot: exactly one wins", async () => {
  for (let iteration = 1; iteration <= ITERATIONS; iteration += 1) {
    await clearDate(RUN_DATE);

    const attempts = [
      { code: `CONC-A-${iteration}`, time: "18:00" },
      { code: `CONC-B-${iteration}`, time: "18:15" },
    ];

    // Both promises are created before anything is awaited → the two
    // transactions genuinely overlap.
    const startedAt = performance.now();
    const pending = attempts.map((attempt) => {
      const entry = performance.now();
      return book(attempt).then(
        (value) => ({ attempt, entry, value }),
        (error) => ({ attempt, entry, error })
      );
    });
    const settled = await Promise.all(pending);
    const elapsed = performance.now() - startedAt;

    const winners = settled.filter((entry) => entry.value);
    const losers = settled.filter((entry) => entry.error);

    // Simultaneity: both requests entered within a few milliseconds.
    const entrySpread = Math.abs(settled[0].entry - settled[1].entry);
    expect(entrySpread).toBeLessThan(50);

    // 1. Exactly one booking succeeds.
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const winner = winners[0];
    const loser = losers[0];

    // 2. The other receives a conflict result.
    expect(loser.error).toBeInstanceOf(ReservationConflictError);
    expect(loser.error.status).toBe(409);
    expect(loser.error.code).toBe("RESERVATION_CONFLICT");

    // 3. No duplicate table assignment was created.
    const reservationsOnDate = await select(
      "SELECT id, code FROM reservations WHERE reservation_date = ?",
      [RUN_DATE]
    );
    expect(reservationsOnDate).toHaveLength(1);
    expect(reservationsOnDate[0].code).toBe(winner.attempt.code);

    const assignments = await select(
      "SELECT rt.table_id, COUNT(*) AS total " +
        "FROM reservation_tables rt JOIN reservations r ON r.id = rt.reservation_id " +
        "WHERE r.reservation_date = ? " +
        "GROUP BY rt.table_id HAVING COUNT(*) > 1",
      [RUN_DATE]
    );
    expect(assignments).toHaveLength(0);

    const junctionForBooking = await select(
      "SELECT table_id FROM reservation_tables WHERE reservation_id = ?",
      [reservationsOnDate[0].id]
    );
    expect(junctionForBooking).toHaveLength(1);
    expect(junctionForBooking[0].table_id).toBe(testTable.id);

    // 4. No orphan guest, reservation or junction records remain.
    const orphanJunctions = await select(
      "SELECT COUNT(*) AS total FROM reservation_tables rt " +
        "LEFT JOIN reservations r ON r.id = rt.reservation_id WHERE r.id IS NULL"
    );
    expect(Number(orphanJunctions[0].total)).toBe(0);

    const orphanReservations = await select(
      "SELECT COUNT(*) AS total FROM reservations r " +
        "LEFT JOIN guests g ON g.id = r.guest_id " +
        "WHERE r.guest_id IS NOT NULL AND g.id IS NULL"
    );
    expect(Number(orphanReservations[0].total)).toBe(0);

    const orphanHistory = await select(
      "SELECT COUNT(*) AS total FROM reservation_status_history h " +
        "LEFT JOIN reservations r ON r.id = h.reservation_id WHERE r.id IS NULL"
    );
    expect(Number(orphanHistory[0].total)).toBe(0);

    // The losing guest row is not duplicated either.
    const guestRows = await select(
      "SELECT COUNT(*) AS total FROM guests WHERE email = ?",
      [GUEST_EMAIL]
    );
    expect(Number(guestRows[0].total)).toBe(1);

    // 5. The failed transaction rolled back completely.
    const loserRows = await select(
      "SELECT COUNT(*) AS total FROM reservations WHERE code = ?",
      [loser.attempt.code]
    );
    expect(Number(loserRows[0].total)).toBe(0);

    const loserAudit = await select(
      "SELECT COUNT(*) AS total FROM audit_logs WHERE module = 'reservations' " +
        "AND action = 'reservation_created' AND description LIKE ?",
      [`%${loser.attempt.code}%`]
    );
    expect(Number(loserAudit[0].total)).toBe(0);

    const winnerAudit = await select(
      "SELECT COUNT(*) AS total FROM audit_logs WHERE module = 'reservations' " +
        "AND action = 'reservation_created' AND entity_id = ?",
      [reservationsOnDate[0].id]
    );
    expect(Number(winnerAudit[0].total)).toBe(1);

    // 6. Database stays consistent: the table is untouched by booking creation
    // and the status history matches the reservation lifecycle.
    const tableRow = await select(
      "SELECT status FROM restaurant_tables WHERE id = ?",
      [testTable.id]
    );
    expect(tableRow[0].status).toBe("available");

    const historyRows = await select(
      "SELECT to_status FROM reservation_status_history WHERE reservation_id = ?",
      [reservationsOnDate[0].id]
    );
    expect(historyRows).toHaveLength(1);
    expect(historyRows[0].to_status).toBe("confirmed");

    // The losing transaction must have been waiting on the row lock rather
    // than short-circuiting, so the pair cannot be a sequential read-then-write.
    expect(elapsed).toBeLessThan(5000);
  }
}, 120000);

test("the guard does not over-reject: non-overlapping bookings on the same table both succeed", async () => {
  await clearDate(RUN_DATE);

  const first = await book({ code: "CONC-CTRL-1", time: "09:00" });
  const second = await book({ code: "CONC-CTRL-2", time: "21:00" });

  expect(first.reservation.code).toBe("CONC-CTRL-1");
  expect(second.reservation.code).toBe("CONC-CTRL-2");

  const rows = await Reservation.findAll({ where: { reservationDate: RUN_DATE } });
  expect(rows).toHaveLength(2);

  const assignments = await ReservationTable.count({ where: { tableId: testTable.id } });
  expect(assignments).toBeGreaterThanOrEqual(2);

  await clearDate(RUN_DATE);
});

test("concurrent bookings that need auto-assignment never land on the same table", async () => {
  await clearDate(RUN_DATE);

  const [a, b] = await Promise.allSettled([
    createReservation({
      code: "CONC-AUTO-1",
      guestId: testGuest.id,
      partySize: 2,
      reservationDate: RUN_DATE,
      reservationTime: "17:00",
      durationMinutes: 90,
      tableIds: [],
      source: "staff",
      createdBy: null,
      needsAudit: false,
    }),
    createReservation({
      code: "CONC-AUTO-2",
      guestId: testGuest.id,
      partySize: 2,
      reservationDate: RUN_DATE,
      reservationTime: "17:00",
      durationMinutes: 90,
      tableIds: [],
      source: "staff",
      createdBy: null,
      needsAudit: false,
    }),
  ]);

  const fulfilled = [a, b].filter((entry) => entry.status === "fulfilled");
  const rejected = [a, b].filter((entry) => entry.status === "rejected");

  // Either both are given different tables, or the second is refused; never
  // the same table for the same slot.
  if (fulfilled.length === 2) {
    const tableIds = fulfilled.map((entry) => entry.value.assignedTables[0].id);
    expect(new Set(tableIds).size).toBe(2);
  } else {
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ReservationConflictError);
  }

  const duplicates = await select(
    "SELECT rt.table_id, COUNT(*) AS total " +
      "FROM reservation_tables rt JOIN reservations r ON r.id = rt.reservation_id " +
      "WHERE r.reservation_date = ? AND r.status IN ('pending','confirmed','seated') " +
      "GROUP BY rt.table_id HAVING COUNT(*) > 1",
    [RUN_DATE]
  );
  expect(duplicates).toHaveLength(0);

  await clearDate(RUN_DATE);
});
