const mongoose = require("mongoose");
const { APPOINTMENT_STATUSES, PAYMENT_STATUSES, CONSULTATION_MODES } = require("../utils/constants");

const appointmentSchema = new mongoose.Schema(
  {
    patientId: { type: String, required: true, index: true },
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "Doctor", required: true, index: true },
    slotId: { type: mongoose.Schema.Types.ObjectId, ref: "Slot", required: true },
    date: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    mode: { type: String, enum: CONSULTATION_MODES, required: true },
    fee: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd" },
    symptoms: { type: String, default: "", maxlength: 2000 },
    medicalHistory: { type: String, default: "", maxlength: 2000 },
    status: { type: String, enum: APPOINTMENT_STATUSES, default: "pending", index: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "unpaid", index: true },
    bookingReference: { type: String, default: "", index: true },
    attendance: { type: String, enum: ["not-marked", "present", "absent"], default: "not-marked" },
    prescription: { type: String, default: "", maxlength: 5000 },
    consultationNotesUrl: { type: String, default: "" },
    rating: { type: Number, min: 1, max: 5 },
    feedback: { type: String, default: "", maxlength: 2000 },
    cancellationReason: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false }
);

// Challenge 2: only one active (non-cancelled) appointment may occupy a
// doctor's date + start time. Cancelled bookings release the slot.
appointmentSchema.index(
  { doctorId: 1, date: 1, startTime: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["pending", "confirmed", "in-progress", "completed"] } },
  }
);

appointmentSchema.index({ patientId: 1, createdAt: -1 });
appointmentSchema.index({ doctorId: 1, date: 1, status: 1 });

module.exports = mongoose.models.Appointment || mongoose.model("Appointment", appointmentSchema);
