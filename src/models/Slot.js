const mongoose = require("mongoose");
const { CONSULTATION_MODES } = require("../utils/constants");

// Database-level guard against two operators booking the exact same doctor/date/time.
const slotSchema = new mongoose.Schema(
  {
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "Doctor", required: true },
    date: { type: String, required: true, index: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    fee: { type: Number, required: true, min: 0 },
    mode: { type: String, enum: CONSULTATION_MODES, required: true },
    status: {
      type: String,
      enum: ["available", "reserved", "booked"],
      default: "available",
      index: true,
    },
    patientId: { type: String, default: null },
    appointmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Appointment", default: null },
  },
  { timestamps: true, versionKey: false }
);

slotSchema.index({ doctorId: 1, date: 1, startTime: 1 }, { unique: true });
slotSchema.index({ doctorId: 1, date: 1, status: 1 });

module.exports = mongoose.models.Slot || mongoose.model("Slot", slotSchema);
