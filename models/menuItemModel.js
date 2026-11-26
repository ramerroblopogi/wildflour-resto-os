import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const MenuItem = sequelize.define(
  "MenuItem",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    categoryId: { type: DataTypes.INTEGER, field: "category_id", allowNull: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    description: { type: DataTypes.STRING(400), allowNull: true },
    sku: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    price: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
    isAvailable: {
      type: DataTypes.BOOLEAN,
      field: "is_available",
      allowNull: false,
      defaultValue: true,
    },
    isTaxable: {
      type: DataTypes.BOOLEAN,
      field: "is_taxable",
      allowNull: false,
      defaultValue: true,
    },
    isSampleData: {
      type: DataTypes.BOOLEAN,
      field: "is_sample_data",
      allowNull: false,
      defaultValue: false,
    },
    // Provenance (migration 008). Nullable: rows created before the migration
    // and items entered by hand simply carry no source.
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
    tableName: "menu_items",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscore: true,
  }
);

export { sequelize };
