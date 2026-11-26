import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const ReservationStatusHistory = sequelize.define(
  "ReservationStatusHistory",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    reservationId: {
      type: DataTypes.INTEGER,
      field: "reservation_id",
      allowNull: false,
    },
    fromStatus: { type: DataTypes.STRING(20), field: "from_status", allowNull: true },
    toStatus: { type: DataTypes.STRING(20), field: "to_status", allowNull: false },
    changedBy: { type: DataTypes.INTEGER, field: "changed_by", allowNull: true },
    reason: { type: DataTypes.STRING(255), allowNull: true },
  },
  {
    tableName: "reservation_status_history",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
    indexes: [
      {
        fields: ["reservation_id", "created_at"],
        name: "reservation_history_reservation_created",
      },
    ],
  }
);

export { sequelize };
