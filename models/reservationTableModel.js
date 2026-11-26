import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const ReservationTable = sequelize.define(
  "ReservationTable",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    reservationId: {
      type: DataTypes.INTEGER,
      field: "reservation_id",
      allowNull: false,
    },
    tableId: { type: DataTypes.INTEGER, field: "table_id", allowNull: false },
  },
  {
    tableName: "reservation_tables",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
    indexes: [
      {
        unique: true,
        fields: ["reservation_id", "table_id"],
        name: "reservation_tables_reservation_table",
      },
      { fields: ["table_id"], name: "reservation_tables_table_id" },
    ],
  }
);

export { sequelize };
