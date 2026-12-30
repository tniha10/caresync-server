const express = require("express");
const Slot = require("../models/Slot");
const { verifyToken, requireRole, requireDoctorProfile } = require("../middleware/auth");
const { CONSULTATION_MODES, MAX_ADVANCE_DAYS } = require("../utils/constants");
const {
  sendError,
  asyncHandler,
  isValidObjectId,
  isDuplicateKeyError,
  parseNumberInRange,
} = require("../utils/http");
const {
  isValidDateString,
  isValidTimeString,
  toMinutes,
  utcToday,
  addDays,
  formatTime12h,
} = require("../utils/time");

const router = express.Router();
// All slot endpoints require a valid JWT; only operators may mutate slots.
router.use(verifyToken);

function serializeSlot(slot) {
  return {
    id: String(slot._id),
    doctorId: String(slot.doctorId),
    date: slot.date,
    startTime: slot.startTime,
    endTime: slot.endTime,
    startTimeLabel: formatTime12h(slot.startTime),
    endTimeLabel: formatTime12h(slot.endTime),
    fee: slot.fee,
    mode: slot.mode,
    status: slot.status,
    patientId: slot.patientId || null,
    appointmentId: slot.appointmentId ? String(slot.appointmentId) : null,
    createdAt: slot.createdAt,
  };
}

function validateSlotInput(body, { partial = false } = {}) {
  const data = {};

  if (!partial || body.date !== undefined) {
    if (!isValidDateString(body.date)) return { error: "Date must be a valid YYYY-MM-DD date." };
    const today = utcToday();
    if (body.date < today || body.date > addDays(today, MAX_ADVANCE_DAYS)) {
      return { error: `Select a date between today and ${MAX_ADVANCE_DAYS} days ahead.` };
    }
    data.date = body.date;
  }

  if (!partial || body.startTime !== undefined) {
    if (!isValidTimeString(body.startTime)) {
      return { error: "startTime must use 24-hour HH:mm format." };
    }
    data.startTime = body.startTime;
  }

  if (!partial || body.endTime !== undefined) {
    if (!isValidTimeString(body.endTime)) {
      return { error: "endTime must use 24-hour HH:mm format." };
    }
    data.endTime = body.endTime;
  }

  if (data.startTime && data.endTime) {
    const duration = toMinutes(data.endTime) - toMinutes(data.startTime);
    if (duration < 15 || duration > 480) {
      return { error: "Consultation duration must be between 15 minutes and 8 hours." };
    }
  }

  if (!partial || body.fee !== undefined) {
    const fee = parseNumberInRange(body.fee, 0, 1000000);
    if (!fee.valid || fee.value === undefined || fee.value <= 0) {
      return { error: "Consultation fee must be a positive number." };
    }
    data.fee = fee.value;
  }

  if (!partial || body.mode !== undefined) {
    if (!CONSULTATION_MODES.includes(body.mode)) {
      return { error: `mode must be one of: ${CONSULTATION_MODES.join(", ")}.` };
    }
    data.mode = body.mode;
  }

  return { data };
}

// Availability lookup for authenticated users.
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = { status: "available" };
    if (req.query.doctorId) {
      if (!isValidObjectId(req.query.doctorId)) return sendError(res, 400, "Invalid doctorId.");
      query.doctorId = req.query.doctorId;
    }
    if (req.query.date) {
      if (!isValidDateString(req.query.date)) return sendError(res, 400, "Invalid date.");
      query.date = req.query.date;
    }
    const slots = await Slot.find(query).sort({ date: 1, startTime: 1 }).limit(300).lean();
    return res.json({ slots: slots.map(serializeSlot) });
  })
);

// Operator slot management — doctorId is always derived from the session.
router.post(
  "/",
  verifyToken,
  requireRole("operator"),
  requireDoctorProfile,
  asyncHandler(async (req, res) => {
    if (req.body.doctorId && String(req.body.doctorId) !== String(req.doctor._id)) {
      return sendError(res, 403, "You can only create slots for your own doctor profile.");
    }
    const { data, error } = validateSlotInput(req.body);
    if (error) return sendError(res, 400, error);

    const overlapping = await Slot.findOne({
      doctorId: req.doctor._id,
      date: data.date,
      $or: [
        { startTime: { $lt: data.endTime }, endTime: { $gt: data.startTime } },
        { startTime: data.startTime },
      ],
    }).lean();
    if (overlapping) {
      return sendError(res, 409, "This slot overlaps or duplicates an existing slot.");
    }

    try {
      const slot = await Slot.create({
        ...data,
        doctorId: req.doctor._id,
        status: "available",
      });
      return res.status(201).json({ slot: serializeSlot(slot) });
    } catch (createError) {
      if (isDuplicateKeyError(createError)) {
        return sendError(res, 409, "This slot overlaps or duplicates an existing slot.");
      }
      throw createError;
    }
  })
);

router.patch(
  "/:id",
  verifyToken,
  requireRole("operator"),
  requireDoctorProfile,
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid slot ID.");
    const slot = await Slot.findOne({ _id: req.params.id, doctorId: req.doctor._id });
    if (!slot) return sendError(res, 404, "Slot not found.");
    if (slot.status !== "available") {
      return sendError(res, 409, "Booked or reserved slots cannot be edited.");
    }

    const { data, error } = validateSlotInput(req.body, { partial: true });
    if (error) return sendError(res, 400, error);
    const next = { ...slot.toObject(), ...data };
    if (toMinutes(next.endTime) <= toMinutes(next.startTime)) {
      return sendError(res, 400, "endTime must be after startTime.");
    }

    const overlapping = await Slot.findOne({
      doctorId: req.doctor._id,
      date: next.date,
      _id: { $ne: slot._id },
      $or: [
        { startTime: { $lt: next.endTime }, endTime: { $gt: next.startTime } },
        { startTime: next.startTime },
      ],
    }).lean();
    if (overlapping) {
      return sendError(res, 409, "This slot overlaps or duplicates an existing slot.");
    }

    try {
      Object.assign(slot, data);
      await slot.save();
      return res.json({ slot: serializeSlot(slot) });
    } catch (saveError) {
      if (isDuplicateKeyError(saveError)) {
        return sendError(res, 409, "This slot overlaps or duplicates an existing slot.");
      }
      throw saveError;
    }
  })
);

router.delete(
  "/:id",
  verifyToken,
  requireRole("operator"),
  requireDoctorProfile,
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid slot ID.");
    const slot = await Slot.findOneAndDelete({
      _id: req.params.id,
      doctorId: req.doctor._id,
      status: "available",
    });
    if (!slot) {
      return sendError(res, 409, "Slot not found or already booked/reserved.");
    }
    return res.json({ message: "Slot removed." });
  })
);

module.exports = router;
