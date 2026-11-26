import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Session = sequelize.define(
  "Session",
  {
    sid: { type: DataTypes.STRING(128), primaryKey: true },
    expires: { type: DataTypes.DATE, allowNull: true },
    data: { type: DataTypes.TEXT("medium"), allowNull: true },
  },
  {
    tableName: "sessions",
    timestamps: false,
  }
);

export { sequelize };
