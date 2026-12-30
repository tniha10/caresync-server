const express = require("express");
const Appointment = require("../models/Appointment");
const Slot = require("../models/Slot");
const Transaction = require("../models/Transaction");
const User = require("../models/User");
const Doctor = require("../models/Doctor");
const ContactTicket = require("../models/ContactTicket");
const { verifyToken, requireRole } = require("../middleware/auth");
const { sendError, asyncHandler, isValidObjectId } = require("../utils/http");
const { formatTime12h } = require("../utils/time");
const { releaseSlot } = require("./appointments");
const { refundStripePayment } = require("./payments");

const transactionsRouter = express.Router();
const appointmentsRouter = express.Router();
const contactRouter = express.Router();
const statsRouter = express.Router();

transactionsRouter.use(verifyToken, requireRole("admin"));
appointmentsRouter.use(verifyToken, requireRole("admin"));
contactRouter.use(verifyToken, requireRole("admin"));
statsRouter.use(verifyToken, requireRole("admin"));

transactionsRouter.get("/", asyncHandler(async (_, res) => {
  const transactions = await Transaction.find().sort({ createdAt: -1 }).limit(300).lean();
  const [appointments, users, doctors] = await Promise.all([
    Appointment.find({ _id: { $in: transactions.map((t) => t.appointmentId) } }).lean(),
    User.find({ _id: { $in: transactions.map((t) => t.patientId) } }).lean(),
    Doctor.find({ _id: { $in: transactions.map((t) => t.doctorId).filter(Boolean) } }).lean(),
  ]);
  const appointmentMap = new Map(appointments.map((a) => [String(a._id), a]));
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const doctorMap = new Map(doctors.map((d) => [String(d._id), d]));

  return res.json({
    transactions: transactions.map((t) => {
      const appointment = appointmentMap.get(String(t.appointmentId));
      const patient = userMap.get(String(t.patientId));
      const doctor = doctorMap.get(String(t.doctorId));
      return {
        id: String(t._id),
        gateway: t.gateway,
        bookingReference: t.bookingReference,
        transactionId: t.transactionId || "",
        gatewaySessionId: t.gatewaySessionId || "",
        patientName: patient?.name || "Patient",
        patientEmail: patient?.email || "",
        doctorName: doctor?.name || "Specialist",
        appointmentDate: appointment?.date || "",
        appointmentTime: appointment ? formatTime12h(appointment.startTime) : "",
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        verifiedAt: t.verifiedAt || null,
        createdAt: t.createdAt,
      };
    }),
  });
}));

appointmentsRouter.patch("/:id/cancel", asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
  const appointment = await Appointment.findById(req.params.id);
  if (!appointment) return sendError(res, 404, "Appointment not found.");
  if (["cancelled", "completed"].includes(appointment.status)) {
    return sendError(res, 409, `Cannot cancel a ${appointment.status} appointment.`);
  }

  if (appointment.paymentStatus === "paid") {
    const transaction = await Transaction.findOne({
      appointmentId: appointment._id,
      status: "paid",
    }).sort({ createdAt: -1 });
    if (transaction?.gateway === "sslcommerz") {
      return sendError(
        res,
        409,
        "SSLCommerz payments require a manual refund before cancellation."
      );
    }
    try {
      await refundStripePayment(appointment);
    } catch (error) {
      return sendError(res, 409, error.message || "Unable to refund this payment automatically.");
    }
  }

  appointment.status = "cancelled";
  appointment.cancellationReason =
    typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 500) : "Cancelled by administrator";
  await appointment.save();
  await releaseSlot(appointment);
  await Slot.updateOne({ appointmentId: appointment._id }, { $set: { status: "available" } });
  await Transaction.updateMany(
    { appointmentId: appointment._id, status: "pending" },
    { $set: { status: "cancelled" } }
  );

  return res.json({ message: "Appointment cancelled.", appointment });
}));

contactRouter.get("/", asyncHandler(async (_, res) => {
  const tickets = await ContactTicket.find().sort({ createdAt: -1 }).limit(100).lean();
  return res.json({ tickets });
}));

contactRouter.patch("/:id/resolve", asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid ticket ID.");
  const ticket = await ContactTicket.findByIdAndUpdate(
    req.params.id,
    { $set: { status: req.body.status === "open" ? "open" : "resolved" } },
    { new: true }
  );
  if (!ticket) return sendError(res, 404, "Ticket not found.");
  return res.json({ ticket });
}));

statsRouter.get("/", asyncHandler(async (_, res) => {
  const [patients, doctors, appointments, revenue] = await Promise.all([
    User.countDocuments({ role: "user" }),
    Doctor.countDocuments({ verificationStatus: "approved" }),
    Appointment.countDocuments(),
    Transaction.aggregate([
      { $match: { status: "paid" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
      { $project: { _id: 0, total: { $round: ["$total", 2] } } },
    ]),
  ]);
  return res.json({
    patients,
    approvedDoctors: doctors,
    appointments,
    totalRevenue: revenue[0]?.total || 0,
  });
}));

module.exports = { transactionsRouter, appointmentsRouter, contactRouter, statsRouter };
