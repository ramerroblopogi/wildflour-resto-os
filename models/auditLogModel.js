import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const AuditLog = sequelize.define(
  "AuditLog",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    userId: { type: DataTypes.INTEGER, field: "user_id", allowNull: true },
    action: { type: DataTypes.STRING(60), allowNull: false },
    module: { type: DataTypes.STRING(40), allowNull: false },
    entityType: { type: DataTypes.STRING(60), field: "entity_type", allowNull: true },
    entityId: { type: DataTypes.INTEGER, field: "entity_id", allowNull: true },
    description: { type: DataTypes.STRING(400), allowNull: true },
    metadata: { type: DataTypes.JSON, allowNull: true },
    ipAddress: { type: DataTypes.STRING(60), field: "ip_address", allowNull: true },
  },
  {
    tableName: "audit_logs",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
