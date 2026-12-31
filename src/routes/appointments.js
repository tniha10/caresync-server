const express = require("express");
const mongoose = require("mongoose");
const Appointment = require("../models/Appointment");
const Slot = require("../models/Slot");
const Doctor = require("../models/Doctor");
const User = require("../models/User");
const Transaction = require("../models/Transaction");
const { verifyToken, requireRole, requireDoctorProfile } = require("../middleware/auth");
const { CURRENCY } = require("../utils/constants");
const {
  sendError,
  asyncHandler,
  isValidObjectId,
  isDuplicateKeyError,
  nonEmptyString,
} = require("../utils/http");
const { isValidDateString, utcToday, formatTime12h } = require("../utils/time");

const patientRouter = express.Router();
const operatorRouter = express.Router();
const adminRouter = express.Router();

async function refreshDoctorRating(doctorId) {
  const [result] = await Appointment.aggregate([
    { $match: { doctorId: new mongoose.Types.ObjectId(String(doctorId)), rating: { $ne: null } } },
    { $group: { _id: "$doctorId", averageRating: { $avg: "$rating" }, ratingCount: { $sum: 1 } } },
    { $project: { _id: 0, averageRating: { $round: ["$averageRating", 2] }, ratingCount: 1 } },
  ]);
  await Doctor.findByIdAndUpdate(doctorId, {
    $set: {
      ratingAverage: result ? result.averageRating : 0,
      ratingCount: result ? result.ratingCount : 0,
    },
  });
}

async function releaseSlot(appointment) {
  const filter = appointment.slotId
    ? { _id: appointment.slotId }
    : { appointmentId: appointment._id };
  await Slot.updateOne(filter, {
    $set: { status: "available", patientId: null, appointmentId: null },
  });
}

async function hydratePatientAppointments(appointments) {
  const doctorIds = [...new Set(appointments.map((a) => String(a.doctorId)))];
  const doctors = await Doctor.find({ _id: { $in: doctorIds } }).lean();
  const doctorMap = new Map(doctors.map((d) => [String(d._id), d]));

  return appointments.map((appointment) => {
    const doctor = doctorMap.get(String(appointment.doctorId));
    return {
      id: String(appointment._id),
      doctorId: String(appointment.doctorId),
      doctorName: doctor?.name || "CareSync Specialist",
      doctorDepartment: doctor?.department || "",
      doctorImage: doctor?.image || "",
      clinicName: doctor?.clinicName || "",
      date: appointment.date,
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      startTimeLabel: formatTime12h(appointment.startTime),
      endTimeLabel: formatTime12h(appointment.endTime),
      mode: appointment.mode,
      fee: appointment.fee,
      currency: appointment.currency,
      symptoms: appointment.symptoms || "",
      status: appointment.status,
      paymentStatus: appointment.paymentStatus,
      bookingReference: appointment.bookingReference || "",
      attendance: appointment.attendance || "not-marked",
      prescription: appointment.prescription || "",
      consultationNotesUrl: appointment.consultationNotesUrl || "",
      rating: appointment.rating ?? null,
      feedback: appointment.feedback || "",
      cancellationReason: appointment.cancellationReason || "",
      createdAt: appointment.createdAt,
    };
  });
}

async function hydrateOperatorAppointments(appointments) {
  const patientIds = [...new Set(appointments.map((a) => a.patientId))];
  const users = await User.find({ _id: { $in: patientIds } }).lean();
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  return appointments.map((appointment) => {
    const patient = userMap.get(String(appointment.patientId));
    return {
      id: String(appointment._id),
      patientId: appointment.patientId,
      patientName: patient?.name || "Patient",
      patientEmail: patient?.email || "",
      patientPhone: patient?.phone || "",
      patientImage: patient?.image || "",
      date: appointment.date,
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      startTimeLabel: formatTime12h(appointment.startTime),
      endTimeLabel: formatTime12h(appointment.endTime),
      mode: appointment.mode,
      fee: appointment.fee,
      currency: appointment.currency,
      symptoms: appointment.symptoms || "",
      medicalHistory: appointment.medicalHistory || "",
      status: appointment.status,
      paymentStatus: appointment.paymentStatus,
      bookingReference: appointment.bookingReference || "",
      attendance: appointment.attendance || "not-marked",
      prescription: appointment.prescription || "",
      consultationNotesUrl: appointment.consultationNotesUrl || "",
      rating: appointment.rating ?? null,
      feedback: appointment.feedback || "",
      createdAt: appointment.createdAt,
    };
  });
}

patientRouter.use(verifyToken, requireRole("user"));

// Challenge 2: atomic slot reservation + status check + DB unique partial index.
patientRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const { slotId, symptoms, medicalHistory } = req.body;

    if (!isValidObjectId(slotId)) {
      return sendError(res, 400, "A valid consultation slot is required.");
    }
    if (symptoms !== undefined && !nonEmptyString(String(symptoms), 2000) && symptoms !== "") {
      return sendError(res, 400, "Symptoms must be under 2000 characters.");
    }
    if (medicalHistory !== undefined && typeof medicalHistory !== "string") {
      return sendError(res, 400, "medicalHistory must be a string.");
    }

    // Step 1: atomically claim an available slot. Only one concurrent request can win.
    const slot = await Slot.findOneAndUpdate(
      { _id: slotId, status: "available" },
      { $set: { status: "reserved", patientId: req.user.id } },
      { new: true }
    );

    if (!slot) {
      return sendError(res, 409, "This consultation slot is already booked or unavailable.");
    }

    try {
      const doctor = await Doctor.findOne({
        _id: slot.doctorId,
        verificationStatus: "approved",
        isSuspended: false,
      }).lean();
      if (!doctor) {
        await releaseSlot({ slotId: slot._id });
        return sendError(res, 404, "This specialist is no longer accepting bookings.");
      }
      if (slot.date < utcToday() || !isValidDateString(slot.date)) {
        await releaseSlot({ slotId: slot._id });
        return sendError(res, 400, "This slot is in the past.");
      }

      // Step 2: verify no active appointment already occupies the doctor's slot.
      const occupied = await Appointment.findOne({
        doctorId: slot.doctorId,
        date: slot.date,
        startTime: slot.startTime,
        status: { $ne: "cancelled" },
      }).lean();
      if (occupied) {
        await releaseSlot({ slotId: slot._id });
        return sendError(res, 409, "This consultation slot has already been booked.");
      }

      const appointment = await Appointment.create({
        patientId: req.user.id,
        doctorId: slot.doctorId,
        slotId: slot._id,
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime,
        mode: slot.mode,
        fee: slot.fee,
        currency: CURRENCY,
        symptoms: typeof symptoms === "string" ? symptoms.trim().slice(0, 2000) : "",
        medicalHistory: typeof medicalHistory === "string" ? medicalHistory.trim().slice(0, 2000) : "",
        status: "pending",
        paymentStatus: "unpaid",
      });

      slot.appointmentId = appointment._id;
      await slot.save();

      const [hydrated] = await hydratePatientAppointments([appointment.toObject()]);
      return res.status(201).json({ appointment: hydrated });
    } catch (error) {
      await releaseSlot({ slotId: slot._id });
      if (isDuplicateKeyError(error)) {
        return sendError(res, 409, "This consultation slot has already been booked.");
      }
      throw error;
    }
  })
);

patientRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    const appointments = await Appointment.find({ patientId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    return res.json({ appointments: await hydratePatientAppointments(appointments) });
  })
);

patientRouter.get(
  "/me/:id",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      patientId: req.user.id,
    }).lean();
    if (!appointment) return sendError(res, 404, "Appointment not found.");
    const [hydrated] = await hydratePatientAppointments([appointment]);
    return res.json({ appointment: hydrated });
  })
);

patientRouter.patch(
  "/me/:id/cancel",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      patientId: req.user.id,
    });
    if (!appointment) return sendError(res, 404, "Appointment not found.");
    if (["cancelled", "completed", "in-progress"].includes(appointment.status)) {
      return sendError(res, 409, `A ${appointment.status} appointment cannot be cancelled.`);
    }
    if (!["pending", "confirmed"].includes(appointment.status)) {
      return sendError(res, 409, "This appointment cannot be cancelled in its current state.");
    }

    // Paid appointments require a real refund outcome before we mark them refunded.
    if (appointment.paymentStatus === "paid") {
      const paidTransaction = await Transaction.findOne({
        appointmentId: appointment._id,
        status: "paid",
      }).sort({ createdAt: -1 });

      if (!paidTransaction) {
        return sendError(res, 409, "Paid transaction record not found. Contact support for assistance.");
      }

      if (paidTransaction.gateway === "stripe") {
        try {
          const { refundStripePayment } = require("./payments");
          await refundStripePayment(appointment);
        } catch (error) {
          return sendError(res, 409, error.message || "Unable to refund this payment automatically. Please contact support.");
        }
      } else if (paidTransaction.gateway === "sslcommerz") {
        return sendError(
          res,
          409,
          "Paid SSLCommerz appointments cannot be auto-refunded. Please contact CareSync support for a manual refund before cancellation."
        );
      } else {
        return sendError(res, 409, "This paid appointment cannot be refunded automatically. Please contact support.");
      }
    }

    appointment.status = "cancelled";
    appointment.cancellationReason =
      typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 500) : "Cancelled by patient";
    if (appointment.paymentStatus === "unpaid" || appointment.paymentStatus === "pending") {
      appointment.paymentStatus = appointment.paymentStatus === "pending" ? "failed" : "unpaid";
    }
    await appointment.save();
    await releaseSlot(appointment);
    await Transaction.updateMany(
      { appointmentId: appointment._id, status: "pending" },
      { $set: { status: "cancelled" } }
    );

    const [hydrated] = await hydratePatientAppointments([appointment.toObject()]);
    return res.json({ appointment: hydrated });
  })
);

patientRouter.patch(
  "/me/:id/rating",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return sendError(res, 400, "Rating must be an integer from 1 to 5.");
    }
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      patientId: req.user.id,
      status: "completed",
    });
    if (!appointment) return sendError(res, 404, "Completed appointment not found.");

    appointment.rating = rating;
    appointment.feedback = typeof req.body.feedback === "string" ? req.body.feedback.trim().slice(0, 2000) : "";
    await appointment.save();
    await refreshDoctorRating(appointment.doctorId);

    return res.json({ message: "Thank you for your feedback." });
  })
);

// ---------- Operator endpoints ----------
operatorRouter.use(verifyToken, requireRole("operator"), requireDoctorProfile);

operatorRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = { doctorId: req.doctor._id };
    if (["pending", "confirmed", "in-progress", "completed", "cancelled"].includes(req.query.status)) {
      query.status = req.query.status;
    }
    const appointments = await Appointment.find(query).sort({ date: -1, startTime: 1 }).limit(300).lean();
    return res.json({ appointments: await hydrateOperatorAppointments(appointments) });
  })
);

operatorRouter.patch(
  "/:id/attendance",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    if (!["present", "absent", "not-marked"].includes(req.body.attendance)) {
      return sendError(res, 400, "attendance must be present, absent, or not-marked.");
    }
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      doctorId: req.doctor._id,
      status: { $ne: "cancelled" },
    });
    if (!appointment) return sendError(res, 404, "Appointment not found.");

    appointment.attendance = req.body.attendance;
    await appointment.save();
    const [hydrated] = await hydrateOperatorAppointments([appointment.toObject()]);
    return res.json({ appointment: hydrated });
  })
);

operatorRouter.patch(
  "/:id/status",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    const nextStatus = req.body.status;
    const allowedTransitions = {
      pending: ["in-progress", "cancelled"],
      confirmed: ["in-progress", "cancelled"],
      "in-progress": ["completed"],
    };

    const appointment = await Appointment.findOne({
      _id: req.params.id,
      doctorId: req.doctor._id,
    });
    if (!appointment) return sendError(res, 404, "Appointment not found.");
    if (!allowedTransitions[appointment.status]?.includes(nextStatus)) {
      return sendError(res, 409, `Cannot move appointment from ${appointment.status} to ${nextStatus}.`);
    }

    appointment.status = nextStatus;
    if (nextStatus === "cancelled") await releaseSlot(appointment);
    await appointment.save();

    const [hydrated] = await hydrateOperatorAppointments([appointment.toObject()]);
    return res.json({ appointment: hydrated });
  })
);

operatorRouter.patch(
  "/:id/prescription",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid appointment ID.");
    const { prescription, consultationNotesUrl } = req.body;
    if (typeof prescription !== "string" || prescription.trim().length > 5000) {
      return sendError(res, 400, "prescription must be a string under 5000 characters.");
    }
    if (
      consultationNotesUrl !== undefined &&
      consultationNotesUrl !== "" &&
      (typeof consultationNotesUrl !== "string" || !/^https?:\/\/[^\s]+$/i.test(consultationNotesUrl))
    ) {
      return sendError(res, 400, "consultationNotesUrl must be a valid http(s) URL.");
    }

    const appointment = await Appointment.findOne({
      _id: req.params.id,
      doctorId: req.doctor._id,
    });
    if (!appointment) return sendError(res, 404, "Appointment not found.");
    if (!["in-progress", "completed"].includes(appointment.status)) {
      return sendError(
        res,
        409,
        `Prescription and consultation notes cannot be updated while the appointment is ${appointment.status}.`
      );
    }

    appointment.prescription = prescription.trim();
    if (consultationNotesUrl !== undefined) {
      appointment.consultationNotesUrl = consultationNotesUrl;
    }
    await appointment.save();

    const [hydrated] = await hydrateOperatorAppointments([appointment.toObject()]);
    return res.json({ appointment: hydrated });
  })
);

// ---------- Admin endpoints ----------
adminRouter.use(verifyToken, requireRole("admin"));

adminRouter.get("/", asyncHandler(async (_, res) => {
  const appointments = await Appointment.find().sort({ createdAt: -1 }).limit(300).lean();
  const patientIds = [...new Set(appointments.map((a) => a.patientId))];
  const doctorIds = [...new Set(appointments.map((a) => String(a.doctorId)))];
  const [users, doctors] = await Promise.all([
    User.find({ _id: { $in: patientIds } }).lean(),
    Doctor.find({ _id: { $in: doctorIds } }).lean(),
  ]);
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const doctorMap = new Map(doctors.map((d) => [String(d._id), d]));

  return res.json({
    appointments: appointments.map((a) => ({
      id: String(a._id),
      patientId: a.patientId,
      patientName: userMap.get(String(a.patientId))?.name || "Patient",
      patientEmail: userMap.get(String(a.patientId))?.email || "",
      doctorId: String(a.doctorId),
      doctorName: doctorMap.get(String(a.doctorId))?.name || "Specialist",
      date: a.date,
      startTime: a.startTime,
      startTimeLabel: formatTime12h(a.startTime),
      mode: a.mode,
      fee: a.fee,
      status: a.status,
      paymentStatus: a.paymentStatus,
      bookingReference: a.bookingReference || "",
      createdAt: a.createdAt,
    })),
  });
}));

module.exports = { patientRouter, operatorRouter, adminRouter, releaseSlot, refreshDoctorRating };
