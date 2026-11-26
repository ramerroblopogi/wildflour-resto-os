import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Ingredient requirement for one menu item. `quantity` is expressed in the
 * inventory item's own unit, so POS consumption needs no runtime conversion.
 */
export const Recipe = sequelize.define(
  "Recipe",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    menuItemId: {
      type: DataTypes.INTEGER,
      field: "menu_item_id",
      allowNull: false,
    },
    inventoryItemId: {
      type: DataTypes.INTEGER,
      field: "inventory_item_id",
      allowNull: false,
    },
    quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    // Yield and waste are recorded but NOT applied: POS deduction still reads
    // `quantity` exactly as before (migration 012).
    yieldPortions: {
      type: DataTypes.DECIMAL(12, 3),
      field: "yield_portions",
      allowNull: true,
    },
    yieldUnit: { type: DataTypes.STRING(20), field: "yield_unit", allowNull: true },
    wastePct: { type: DataTypes.DECIMAL(5, 2), field: "waste_pct", allowNull: true },
    approvedBy: { type: DataTypes.STRING(120), field: "approved_by", allowNull: true },
    // Provenance (migration 008).
    sourceUrl: { type: DataTypes.STRING(255), field: "source_url", allowNull: true },
    sourceClassification: {
      type: DataTypes.STRING(30),
      field: "source_classification",
      allowNull: true,
    },
    sourceDocumentRef: {
      type: DataTypes.STRING(255),
      field: "source_document_ref",
      allowNull: true,
    },
    verifiedBy: { type: DataTypes.STRING(120), field: "verified_by", allowNull: true },
    dateRecorded: { type: DataTypes.DATEONLY, field: "date_recorded", allowNull: true },
    verificationStatus: {
      type: DataTypes.STRING(30),
      field: "verification_status",
      allowNull: true,
    },
  },
  {
    tableName: "recipes",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
