const express = require("express");
const User = require("../models/User");
const Doctor = require("../models/Doctor");
const { verifyToken, requireRole } = require("../middleware/auth");
const { ROLES } = require("../utils/constants");
const { sendError, asyncHandler, escapeText, nonEmptyString } = require("../utils/http");
const { publicUser } = require("../utils/serializers");

const router = express.Router();
router.use(verifyToken);

router.get("/me", asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).lean();
  if (!user) return sendError(res, 401, "Your account could not be found.");
  return res.json({ user: publicUser(user) });
}));

router.patch("/me", asyncHandler(async (req, res) => {
  const updates = {};
  if (req.body.name !== undefined) {
    if (!nonEmptyString(req.body.name, 120)) {
      return sendError(res, 400, "Name must be between 1 and 120 characters.");
    }
    updates.name = req.body.name.trim();
  }
  if (req.body.phone !== undefined) {
    if (typeof req.body.phone !== "string" || req.body.phone.trim().length > 30) {
      return sendError(res, 400, "Phone must be a string under 30 characters.");
    }
    updates.phone = req.body.phone.trim();
  }
  if (req.body.bio !== undefined) {
    if (typeof req.body.bio !== "string" || req.body.bio.trim().length > 1500) {
      return sendError(res, 400, "Bio must be a string under 1500 characters.");
    }
    updates.bio = req.body.bio.trim();
  }
  if (req.body.image !== undefined) {
    if (!nonEmptyString(req.body.image, 1000) || !/^https?:\/\/[^\s]+$/i.test(req.body.image.trim())) {
      return sendError(res, 400, "Image must be a valid http(s) URL.");
    }
    updates.image = req.body.image.trim();
  }

  // role, isBlocked, email and password are deliberately ignored.
  const user = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true }).lean();
  if (!user) return sendError(res, 401, "Your account could not be found.");

  if (req.user.role === "operator" && (updates.name || updates.image || updates.phone)) {
    await Doctor.updateOne(
      { userId: req.user.id },
      { $set: Object.fromEntries(Object.entries(updates).filter(([key]) => ["name", "image", "phone"].includes(key))) }
    );
  }

  return res.json({ user: publicUser(user) });
}));

router.use(requireRole("admin"));

router.get("/admin", asyncHandler(async (req, res) => {
  const query = {};
  if (ROLES.includes(req.query.role)) query.role = req.query.role;
  if (typeof req.query.search === "string" && req.query.search.trim()) {
    const pattern = escapeText(req.query.search.trim());
    query.$or = [
      { name: { $regex: pattern, $options: "i" } },
      { email: { $regex: pattern, $options: "i" } },
    ];
  }
  const users = await User.find(query).sort({ createdAt: -1 }).limit(300).lean();
  const doctors = await Doctor.find({ userId: { $in: users.map((u) => String(u._id)) } }).lean();
  const doctorMap = new Map(doctors.map((d) => [d.userId, d]));

  return res.json({
    users: users.map((user) => ({
      ...publicUser(user),
      doctorStatus: doctorMap.get(String(user._id))?.verificationStatus || null,
      doctorId: doctorMap.get(String(user._id)) ? String(doctorMap.get(String(user._id))._id) : null,
    })),
  });
}));

router.get("/admin/:id", asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return sendError(res, 404, "User not found.");
  const doctor = await Doctor.findOne({ userId: req.params.id }).lean();
  return res.json({
    user: {
      ...publicUser(user),
      doctorStatus: doctor?.verificationStatus || null,
      doctorId: doctor ? String(doctor._id) : null,
    },
  });
}));

router.patch("/admin/:id/block", asyncHandler(async (req, res) => {
  if (typeof req.body.isBlocked !== "boolean") {
    return sendError(res, 400, "isBlocked must be a boolean.");
  }
  const user = await User.findById(req.params.id);
  if (!user) return sendError(res, 404, "User not found.");
  if (String(user._id) === req.user.id) return sendError(res, 400, "You cannot block your own admin account.");
  if (user.role === "admin") return sendError(res, 403, "Admin accounts cannot be blocked through this endpoint.");

  user.isBlocked = req.body.isBlocked;
  await user.save();
  return res.json({ user: publicUser(user) });
}));

router.patch("/admin/:id/role", asyncHandler(async (req, res) => {
  if (!ROLES.includes(req.body.role)) {
    return sendError(res, 400, `role must be one of: ${ROLES.join(", ")}.`);
  }
  const user = await User.findById(req.params.id);
  if (!user) return sendError(res, 404, "User not found.");
  if (String(user._id) === req.user.id) return sendError(res, 400, "You cannot change your own role.");
  if (req.body.role === "admin" && user.role !== "admin") {
    return sendError(res, 403, "Promote to admin only through the secure admin bootstrap script.");
  }

  user.role = req.body.role;
  await user.save();
  if (req.body.role !== "operator") {
    await Doctor.updateOne({ userId: user._id }, { $set: { isSuspended: true } });
  }
  return res.json({ user: publicUser(user) });
}));

module.exports = router;
