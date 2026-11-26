import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const InventoryItem = sequelize.define(
  "InventoryItem",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    sku: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    unit: {
      type: DataTypes.ENUM("g", "kg", "ml", "l", "pc", "pack", "bottle", "slice"),
      allowNull: false,
      defaultValue: "pc",
    },
    quantityOnHand: {
      type: DataTypes.DECIMAL(12, 3),
      field: "quantity_on_hand",
      allowNull: false,
      defaultValue: 0,
    },
    reorderThreshold: {
      type: DataTypes.DECIMAL(12, 3),
      field: "reorder_threshold",
      allowNull: false,
      defaultValue: 0,
    },
    unitCost: {
      type: DataTypes.DECIMAL(10, 4),
      field: "unit_cost",
      allowNull: false,
      defaultValue: 0,
    },
    supplierId: { type: DataTypes.INTEGER, field: "supplier_id", allowNull: true },
    categoryId: { type: DataTypes.INTEGER, field: "category_id", allowNull: true },
    expiresAt: { type: DataTypes.DATEONLY, field: "expires_at", allowNull: true },
    notes: { type: DataTypes.STRING(400), allowNull: true },
    storageArea: { type: DataTypes.STRING(60), field: "storage_area", allowNull: true },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
    isSampleData: {
      type: DataTypes.BOOLEAN,
      field: "is_sample_data",
      allowNull: false,
      defaultValue: false,
    },
    // Provenance (migration 008); nullable so existing rows stay valid.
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
    tableName: "inventory_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
