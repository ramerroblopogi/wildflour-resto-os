import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/**
 * Append-only stock ledger. A row is never updated or deleted; corrections are
 * new movements. `balanceAfter` snapshots the running balance for audit.
 *
 * types:
 *   receive    supplier delivery / stock-in
 *   issue      deliberate stock-out (issued to kitchen, spoilage, transfer)
 *   adjustment manual correction with a mandatory reason
 *   waste      recorded spoilage
 *   sale       POS payment consumption (reference_type = 'pos_order')
 *   restore    refund reversal of a sale (reference_type = 'pos_order_refund')
 *   count      physical count posting
 *   opening    opening balance from an authorised physical count
 *              (reference_type = 'opening_stock'; importer only)
 */
export const StockMovement = sequelize.define(
  "StockMovement",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    inventoryItemId: {
      type: DataTypes.INTEGER,
      field: "inventory_item_id",
      allowNull: false,
    },
    type: {
      type: DataTypes.ENUM(
        "receive",
        "issue",
        "adjustment",
        "waste",
        "sale",
        "restore",
        "count",
        "opening"
      ),
      allowNull: false,
    },
    quantityDelta: {
      type: DataTypes.DECIMAL(12, 3),
      field: "quantity_delta",
      allowNull: false,
    },
    balanceAfter: {
      type: DataTypes.DECIMAL(12, 3),
      field: "balance_after",
      allowNull: false,
    },
    unitCost: {
      type: DataTypes.DECIMAL(10, 4),
      field: "unit_cost",
      allowNull: true,
    },
    supplierId: {
      type: DataTypes.INTEGER,
      field: "supplier_id",
      allowNull: true,
    },
    referenceType: {
      type: DataTypes.STRING(40),
      field: "reference_type",
      allowNull: true,
    },
    referenceId: {
      type: DataTypes.INTEGER,
      field: "reference_id",
      allowNull: true,
    },
    notes: { type: DataTypes.STRING(400), allowNull: true },
    userId: { type: DataTypes.INTEGER, field: "user_id", allowNull: true },
  },
  {
    tableName: "stock_movements",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
