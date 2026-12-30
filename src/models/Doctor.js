const mongoose = require("mongoose");
const { DEPARTMENTS, VERIFICATION_STATUSES } = require("../utils/constants");

const doctorSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, default: "" },
    image: { type: String, default: "" },
    department: { type: String, required: true, enum: DEPARTMENTS, index: true },
    specialty: { type: String, required: true, trim: true, maxlength: 160 },
    licenseNumber: { type: String, required: true, trim: true, maxlength: 100 },
    licenseDocumentUrl: { type: String, default: "" },
    certificateUrls: { type: [String], default: [] },
    clinicName: { type: String, default: "", trim: true, maxlength: 160 },
    clinicAffiliation: { type: String, default: "", trim: true, maxlength: 160 },
    location: { type: String, required: true, trim: true, maxlength: 120, index: true },
    consultationFee: { type: Number, required: true, min: 0, index: true },
    experienceYears: { type: Number, default: 0, min: 0, max: 80 },
    bio: { type: String, default: "", maxlength: 2000 },
    ratingAverage: { type: Number, default: 0, min: 0, max: 5 },
    ratingCount: { type: Number, default: 0, min: 0 },
    verificationStatus: {
      type: String,
      enum: VERIFICATION_STATUSES,
      default: "pending",
      index: true,
    },
    verificationNote: { type: String, default: "" },
    verifiedAt: { type: Date },
    isSuspended: { type: Boolean, default: false },
    isSample: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false }
);

doctorSchema.index({ verificationStatus: 1, isSuspended: 1, department: 1 });

module.exports = mongoose.models.Doctor || mongoose.model("Doctor", doctorSchema);
