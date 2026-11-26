import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Existing reservations table, extended additively by migration 003.
 * `guestName/guestEmail/guestPhone` are compatibility snapshots; the
 * `guestId` relation is authoritative. `tableId` mirrors the first assigned
 * table for POS compatibility; `reservation_tables` holds the full assignment.
 */
export const Reservation = sequelize.define(
  "Reservation",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    code: { type: DataTypes.STRING(30), allowNull: false, unique: true },
    guestId: { type: DataTypes.INTEGER, field: "guest_id", allowNull: true },
    guestName: { type: DataTypes.STRING(120), field: "guest_name", allowNull: false },
    guestEmail: { type: DataTypes.STRING(160), field: "guest_email", allowNull: true },
    guestPhone: { type: DataTypes.STRING(40), field: "guest_phone", allowNull: true },
    partySize: { type: DataTypes.INTEGER, field: "party_size", allowNull: false },
    reservationDate: {
      type: DataTypes.DATEONLY,
      field: "reservation_date",
      allowNull: false,
    },
    reservationTime: {
      type: DataTypes.TIME,
      field: "reservation_time",
      allowNull: false,
    },
    durationMinutes: {
      type: DataTypes.INTEGER,
      field: "duration_minutes",
      allowNull: false,
      defaultValue: 90,
    },
    tableId: { type: DataTypes.INTEGER, field: "table_id", allowNull: true },
    status: {
      type: DataTypes.ENUM(
        "pending",
        "confirmed",
        "seated",
        "completed",
        "cancelled",
        "no_show",
        "rejected"
      ),
      allowNull: false,
      defaultValue: "pending",
    },
    source: {
      type: DataTypes.ENUM("staff", "public"),
      allowNull: false,
      defaultValue: "staff",
    },
    notes: { type: DataTypes.TEXT, allowNull: true },
    createdBy: { type: DataTypes.INTEGER, field: "created_by", allowNull: true },
    confirmedAt: { type: DataTypes.DATE, field: "confirmed_at", allowNull: true },
    seatedAt: { type: DataTypes.DATE, field: "seated_at", allowNull: true },
    completedAt: { type: DataTypes.DATE, field: "completed_at", allowNull: true },
    cancelledAt: { type: DataTypes.DATE, field: "cancelled_at", allowNull: true },
    rejectedAt: { type: DataTypes.DATE, field: "rejected_at", allowNull: true },
    cancelReason: {
      type: DataTypes.STRING(255),
      field: "cancel_reason",
      allowNull: true,
    },
    publicTokenHash: {
      type: DataTypes.CHAR(64),
      field: "public_token_hash",
      allowNull: true,
    },
    publicTokenExpiresAt: {
      type: DataTypes.DATE,
      field: "public_token_expires_at",
      allowNull: true,
    },
    submissionKey: {
      type: DataTypes.CHAR(64),
      field: "submission_key",
      allowNull: true,
    },
  },
  {
    tableName: "reservations",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
