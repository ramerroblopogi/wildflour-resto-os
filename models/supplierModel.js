import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

/** Existing suppliers table used by inventory receiving and supplier history. */
export const Supplier = sequelize.define(
  "Supplier",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(120), allowNull: false, unique: true },
    contactPerson: {
      type: DataTypes.STRING(120),
      field: "contact_person",
      allowNull: true,
    },
    email: { type: DataTypes.STRING(160), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    address: { type: DataTypes.STRING(255), allowNull: true },
    notes: { type: DataTypes.STRING(255), allowNull: true },
    isActive: {
      type: DataTypes.BOOLEAN,
      field: "is_active",
      allowNull: false,
      defaultValue: true,
    },
    // Provenance (migration 008). A supplier without a source document is not
    // accepted by the importer, but the columns stay nullable for hand entry.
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
    tableName: "suppliers",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
    underscored: true,
  }
);

export { sequelize };
