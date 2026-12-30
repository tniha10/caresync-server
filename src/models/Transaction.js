const mongoose = require("mongoose");

const transactionSchema = new mongoose.Schema(
  {
    appointmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Appointment", required: true, index: true },
    patientId: { type: String, required: true, index: true },
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "Doctor" },
    gateway: { type: String, enum: ["stripe", "sslcommerz"], required: true },
    bookingReference: { type: String, required: true, index: true },
    transactionId: { type: String, default: "" },
    gatewaySessionId: { type: String, default: "" },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd" },
    status: {
      type: String,
      enum: ["pending", "paid", "failed", "cancelled", "refunded"],
      default: "pending",
      index: true,
    },
    verifiedAt: { type: Date },
    gatewayResponse: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true, versionKey: false }
);

transactionSchema.index({ gateway: 1, bookingReference: 1 }, { unique: true });
transactionSchema.index({ gatewaySessionId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.models.Transaction || mongoose.model("Transaction", transactionSchema);
