import { buildSort } from "../services/sorting.js";
import crypto from "node:crypto";
import { Op } from "sequelize";
import {
  Reservation,
  Guest,
  RestaurantTable,
  ReservationTable,
  ReservationStatusHistory,
  sequelize,
} from "../models/index.js";
import {
  createReservation,
  transitionReservation,
  checkPublicStatus,
  isValidTransition,
  normalizePhone,
  normalizeDate,
  timeToMinutes,
  minutesToTime,
  ReservationConflictError,
} from "../services/reservationService.js";
import { can } from "../middleware/auth.js";

const PARTY_SIZES = [2, 4, 6, 8, 10, 12, 15, 20];
const STATUSES = ["pending", "confirmed", "seated", "completed", "cancelled", "rejected"];

function bookingCode(dateStr, source) {
  const prefix = String(dateStr || new Date().toISOString().slice(0, 10)).slice(0, 4);
  const tag = source === "public" ? "PUB" : "RES";
  return `${prefix}-${tag}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function idList(value) {
  const raw = Array.isArray(value) ? value : [value];
  return raw
    .filter((entry) => entry !== undefined && entry !== null && entry !== "")
    .map((entry) => Number(entry))
    .filter((entry) => Number.isInteger(entry) && entry > 0);
}

/** Finds an existing guest by contact details, or creates one. */
async function resolveGuest({ name, email, phone, createdBy = null }) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return { guest: null, created: false };

  const normalisedPhone = normalizePhone(phone);
  const normalisedEmail = email ? String(email).trim().toLowerCase() : null;

  const or = [];
  if (normalisedEmail) or.push({ email: normalisedEmail });
  if (normalisedPhone) or.push({ phone: normalisedPhone });

  if (or.length) {
    const existing = await Guest.findOne({ where: { [Op.or]: or } });
    if (existing) return { guest: existing, created: false };
  }

  const guest = await Guest.create({
    name: trimmed,
    email: normalisedEmail,
    phone: normalisedPhone,
    createdBy,
  });
  return { guest, created: true };
}

/** Removes a guest row that only existed for a booking that failed. */
async function discardGuestIfUnused(guest, created) {
  if (!guest || !created) return;
  const attached = await Reservation.count({ where: { guestId: guest.id } });
  if (attached === 0) await guest.destroy();
}

export const reservationIndex = async (req, res) => {
  const sort = buildSort({
    basePath: "/reservations",
    query: req.query,
    allowed: {
      code: { order: (dir) => [["code", dir.toUpperCase()]] },
      guest: { order: (dir) => [["guest", "name", dir.toUpperCase()]] },
      party: { order: (dir) => [["partySize", dir.toUpperCase()]] },
      date: { order: (dir) => [["reservationDate", dir.toUpperCase()]] },
      time: { order: (dir) => [["reservationTime", dir.toUpperCase()]] },
      status: { order: (dir) => [["status", dir.toUpperCase()]] },
    },
    defaultKey: "date",
    defaultDir: "desc",
  });

  const reservations = await Reservation.findAll({
    include: [
      { model: Guest, as: "guest", attributes: ["id", "name", "email", "phone"] },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
    ],
    order: [...sort.order, ["id", "DESC"]],
    limit: 200,
  });

  return res.render("reservations/index", {
    title: "Reservations",
    reservations,
    sort,
    canEdit: can(req.user, "reservations", "update"),
    canCreate: can(req.user, "reservations", "create"),
  });
};

export const reservationCalendar = async (req, res) => {
  const date = req.query.date ? new Date(req.query.date) : new Date();
  const startOfWeek = new Date(date);
  startOfWeek.setDate(date.getDate() - date.getDay());
  startOfWeek.setHours(0, 0, 0, 0);
  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setDate(startOfWeek.getDate() + 6);

  const reservations = await Reservation.findAll({
    where: {
      reservationDate: { [Op.between]: [startOfWeek, endOfWeek] },
      status: { [Op.in]: ["pending", "confirmed", "seated"] },
    },
    include: [
      { model: Guest, as: "guest", attributes: ["id", "name"] },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
    ],
    order: [["reservationDate", "ASC"], ["reservationTime", "ASC"]],
  });

  const byDate = new Map();
  for (const reservation of reservations) {
    const key = String(reservation.reservationDate);
    const bucket = byDate.get(key) ?? [];
    bucket.push(reservation);
    byDate.set(key, bucket);
  }

  const days = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const day = new Date(startOfWeek);
    day.setDate(startOfWeek.getDate() + offset);
    const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(
      day.getDate()
    ).padStart(2, "0")}`;
    days.push({
      date: key,
      dayNumber: day.getDate(),
      isToday: key === new Date().toISOString().slice(0, 10),
      reservations: byDate.get(key) ?? [],
    });
  }

  return res.render("reservations/calendar", {
    title: "Reservation Calendar",
    date,
    startOfWeek,
    endOfWeek,
    days,
    reservations,
    canEdit: can(req.user, "reservations", "update"),
  });
};

export const reservationNewStaff = async (req, res) => {
  const tables = await RestaurantTable.findAll({
    where: { status: { [Op.ne]: "inactive" } },
    order: [["capacity", "ASC"], ["label", "ASC"]],
  });

  return res.render("reservations/form", {
    title: "New Reservation",
    mode: "create",
    reservation: null,
    tableOptions: tables.map((table) => ({
      id: table.id,
      label: table.label,
      capacity: table.capacity,
      selected: false,
    })),
    partySizeOptions: PARTY_SIZES,
    statuses: STATUSES,
    canSave: can(req.user, "reservations", "create"),
  });
};

export const reservationCreateStaff = async (req, res) => {
  const {
    guestName,
    guestEmail,
    guestPhone,
    partySize,
    reservationDate,
    reservationTime,
    notes = null,
  } = req.body;

  const selectedTables = idList(req.body.tableIds);

  const { guest, created } = await resolveGuest({
    name: guestName,
    email: guestEmail,
    phone: guestPhone,
    createdBy: req.user.id,
  });

  if (!guest) {
    req.flash("error_msg", "A guest name is required.");
    return res.redirect("/reservations/new");
  }

  try {
    const dateStr = normalizeDate(reservationDate);
    const result = await createReservation({
      code: bookingCode(dateStr, "staff"),
      guestId: guest.id,
      partySize,
      reservationDate: dateStr,
      reservationTime,
      tableIds: selectedTables,
      source: "staff",
      notes,
      createdBy: req.user.id,
      needsAudit: true,
    });

    req.flash(
      "success_msg",
      `Reservation ${result.reservation.code} created on ${result.assignedTables
        .map((table) => table.label)
        .join(", ")}.`
    );
    return res.redirect("/reservations");
  } catch (error) {
    await discardGuestIfUnused(guest, created);
    if (error instanceof ReservationConflictError) {
      req.flash("error_msg", error.message);
      return res.redirect("/reservations/new");
    }
    throw error;
  }
};

export const reservationEdit = async (req, res) => {
  const reservation = await Reservation.findByPk(req.params.id, {
    include: [
      { model: Guest, as: "guest" },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
    ],
  });
  if (!reservation) {
    res.status(404);
    return res.render("errors/404", { title: "Not found" });
  }

  const assigned = new Set(reservation.tableAssignments.map((entry) => entry.tableId));
  const tables = await RestaurantTable.findAll({ order: [["label", "ASC"]] });
  return res.render("reservations/form", {
    title: `Edit Reservation ${reservation.code}`,
    mode: "edit",
    reservation,
    tableOptions: tables.map((table) => ({
      id: table.id,
      label: table.label,
      capacity: table.capacity,
      selected: assigned.has(table.id),
    })),
    partySizeOptions: PARTY_SIZES,
    statuses: STATUSES,
    canSave: can(req.user, "reservations", "update"),
  });
};

export const reservationUpdate = async (req, res) => {
  const existing = await Reservation.findByPk(req.params.id);
  if (!existing) {
    res.status(404);
    return res.render("errors/404", { title: "Not found" });
  }

  const { guestName, guestEmail, guestPhone, partySize, notes = null, status } = req.body;
  const selectedTables = idList(req.body.tableIds);
  const dateStr = normalizeDate(req.body.reservationDate || existing.reservationDate);
  const startMinutes = timeToMinutes(req.body.reservationTime || existing.reservationTime);

  const { guest } = await resolveGuest({
    name: guestName || existing.guestName,
    email: guestEmail ?? existing.guestEmail,
    phone: guestPhone ?? existing.guestPhone,
    createdBy: req.user.id,
  });

  try {
    await sequelize.transaction(async (tx) => {
      await existing.update(
        {
          guestId: guest ? guest.id : existing.guestId,
          guestName: guest ? guest.name : existing.guestName,
          guestEmail: guest ? guest.email : existing.guestEmail,
          guestPhone: guest ? guest.phone : existing.guestPhone,
          partySize: partySize ? Number(partySize) : existing.partySize,
          reservationDate: dateStr,
          reservationTime: minutesToTime(startMinutes),
          notes,
          tableId: selectedTables[0] ?? existing.tableId,
        },
        { transaction: tx }
      );

      await ReservationTable.destroy({
        where: { reservationId: existing.id },
        transaction: tx,
      });

      if (selectedTables.length) {
        await ReservationTable.bulkCreate(
          selectedTables.map((tableId) => ({ reservationId: existing.id, tableId })),
          { transaction: tx }
        );
      }
    });
  } catch (error) {
    if (error instanceof ReservationConflictError) {
      req.flash("error_msg", error.message);
      return res.redirect(`/reservations/${existing.id}/edit`);
    }
    throw error;
  }

  if (status && status !== existing.status && isValidTransition(existing.status, status)) {
    await transitionReservation({
      reservationId: existing.id,
      toStatus: status,
      changedBy: req.user.id,
      reason: req.body.transitionReason || null,
    });
  }

  req.flash("success_msg", `Reservation ${existing.code} updated.`);
  return res.redirect("/reservations");
};

export const reservationView = async (req, res) => {
  const reservation = await Reservation.findByPk(req.params.id, {
    include: [
      { model: Guest, as: "guest", attributes: ["id", "name", "email", "phone"] },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
    ],
  });
  if (!reservation) {
    res.status(404);
    return res.render("errors/404", { title: "Not found" });
  }

  const history = await ReservationStatusHistory.findAll({
    where: { reservationId: reservation.id },
    order: [["created_at", "ASC"]],
  });

  return res.render("reservations/show", {
    title: `Reservation ${reservation.code}`,
    reservation,
    history,
    canEdit: can(req.user, "reservations", "update"),
  });
};

export const reservationPublicNew = async (req, res) => {
  const tables = await RestaurantTable.findAll({
    where: { status: { [Op.ne]: "inactive" } },
    order: [["capacity", "ASC"], ["label", "ASC"]],
  });
  return res.render("reservations/public-form", {
    title: "Book a Table",
    tables,
    partySizeOptions: PARTY_SIZES,
    today: new Date().toISOString().slice(0, 10),
    canBook: true,
  });
};

export const reservationPublicCreate = async (req, res) => {
  const {
    fullName,
    contactNumber,
    email,
    partySize,
    reservationDate,
    reservationTime,
    tableId,
    notes = null,
  } = req.body;

  const guestName = String(fullName || "").trim();
  if (!guestName) {
    req.flash("error_msg", "Name is required.");
    return res.redirect("/reservations/public/new");
  }

  const { guest, created } = await resolveGuest({
    name: guestName,
    email,
    phone: contactNumber,
  });

  try {
    const dateStr = normalizeDate(reservationDate);
    const result = await createReservation({
      code: bookingCode(dateStr, "public"),
      guestId: guest.id,
      partySize,
      reservationDate: dateStr,
      reservationTime,
      tableIds: idList(tableId),
      source: "public",
      notes,
      createdBy: null,
      needsAudit: true,
    });

    req.flash(
      "success_msg",
      `Reservation ${result.reservation.code} submitted. Staff confirmation is required.`
    );
    return res.redirect(`/reservations/public/confirm/${result.reservation.id}`);
  } catch (error) {
    await discardGuestIfUnused(guest, created);
    if (error instanceof ReservationConflictError || error.status === 400) {
      req.flash("error_msg", error.message);
      return res.redirect("/reservations/public/new");
    }
    throw error;
  }
};

export const reservationPublicConfirm = async (req, res) => {
  const reservation = await Reservation.findByPk(req.params.id, {
    include: [
      { model: Guest, as: "guest" },
      {
        model: ReservationTable,
        as: "tableAssignments",
        include: [{ model: RestaurantTable, as: "table" }],
      },
    ],
  });
  if (!reservation) {
    res.status(404);
    return res.render("errors/404", { title: "Not found" });
  }

  if (reservation.source !== "public") {
    req.flash("error_msg", "This is not a public booking.");
    return res.redirect("/reservations");
  }

  return res.render("reservations/public-confirm", {
    title: "Booking Confirmation",
    reservation,
    token: reservation.publicTokenHash,
  });
};

export const reservationPublicStatus = async (req, res) => {
  const { tokenHash, code } = req.body || {};
  if (!tokenHash && !code) {
    return res.status(400).json({ error: "Token or code required" });
  }
  const result = await checkPublicStatus({ tokenHash, code });
  if (!result) {
    return res.status(404).json({ error: "Booking not found or expired" });
  }
  return res.json({ ok: true, reservation: result });
};

export const reservationTransition = async (req, res) => {
  try {
    await transitionReservation({
      reservationId: req.params.id,
      toStatus: req.body.toStatus,
      changedBy: req.user.id,
      reason: req.body.reason || null,
    });
    req.flash("success_msg", `Reservation moved to ${req.body.toStatus}.`);
  } catch (error) {
    if (error.status === 409 || error instanceof ReservationConflictError) {
      req.flash("error_msg", error.message);
    } else {
      throw error;
    }
  }
  return res.redirect(`/reservations/${req.params.id}`);
};

export const reservationCancel = async (req, res) => {
  const reservation = await Reservation.findByPk(req.params.id);
  if (!reservation) {
    res.status(404);
    return res.render("errors/404", { title: "Not found" });
  }

  if (reservation.status === "completed" || reservation.status === "rejected") {
    req.flash("error_msg", `Cannot cancel a ${reservation.status} reservation.`);
    return res.redirect(`/reservations/${reservation.id}`);
  }

  try {
    await transitionReservation({
      reservationId: reservation.id,
      toStatus: "cancelled",
      changedBy: req.user.id,
      reason: req.body.reason || null,
    });
    req.flash("success_msg", `Reservation ${reservation.code} cancelled.`);
  } catch (error) {
    if (error.status === 409 || error instanceof ReservationConflictError) {
      req.flash("error_msg", error.message);
    } else {
      throw error;
    }
  }

  return res.redirect(`/reservations/${reservation.id}`);
};
