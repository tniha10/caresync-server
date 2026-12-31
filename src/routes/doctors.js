const express = require("express");
const Doctor = require("../models/Doctor");
const User = require("../models/User");
const { verifyToken, requireRole } = require("../middleware/auth");
const {
  DEPARTMENTS,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  VERIFICATION_STATUSES,
} = require("../utils/constants");
const {
  sendError,
  asyncHandler,
  isValidObjectId,
  escapeText,
  parsePagination,
  parseNumberInRange,
  nonEmptyString,
} = require("../utils/http");
const { publicDoctor } = require("../utils/serializers");

const publicRouter = express.Router();
const adminRouter = express.Router();
const departmentsRouter = express.Router();

const SAFE_URL = /^https?:\/\/[^\s]+$/i;
const STORED_DOCUMENT_URL = /^\/api\/uploads\/documents\/[a-f0-9]{32}\.(?:pdf|png|jpg|webp)$/i;

function isAllowedDocumentReference(value) {
  return typeof value === "string" && (SAFE_URL.test(value) || STORED_DOCUMENT_URL.test(value));
}

function validateDoctorApplication(body, { partial = false } = {}) {
  const data = {};

  if (!partial || body.department !== undefined) {
    if (!DEPARTMENTS.includes(body.department)) {
      return { error: `Department must be one of: ${DEPARTMENTS.join(", ")}.` };
    }
    data.department = body.department;
  }

  const requiredText = [
    ["specialty", 160],
    ["licenseNumber", 100],
    ["location", 120],
  ];
  for (const [field, max] of requiredText) {
    if (!partial || body[field] !== undefined) {
      if (!nonEmptyString(body[field], max)) {
        return { error: `${field} is required (max ${max} characters).` };
      }
      data[field] = body[field].trim();
    }
  }

  if (!partial || body.consultationFee !== undefined) {
    const fee = parseNumberInRange(body.consultationFee, 0, 1000000);
    if (!fee.valid || fee.value === undefined || fee.value <= 0) {
      return { error: "Consultation fee must be a positive number." };
    }
    data.consultationFee = fee.value;
  }

  if (!partial || body.licenseDocumentUrl !== undefined) {
    if (!nonEmptyString(body.licenseDocumentUrl, 1000) || !isAllowedDocumentReference(body.licenseDocumentUrl.trim())) {
      return { error: "A valid medical license document is required (upload a PDF/image or provide a secure https URL)." };
    }
    data.licenseDocumentUrl = body.licenseDocumentUrl.trim();
  }

  if (body.certificateUrls !== undefined) {
    if (!Array.isArray(body.certificateUrls) || body.certificateUrls.length > 8) {
      return { error: "certificateUrls must be an array of up to 8 URLs." };
    }
    if (!body.certificateUrls.every((url) => typeof url === "string" && isAllowedDocumentReference(url.trim()))) {
      return { error: "All certificate URLs must be valid secure https URLs or uploaded document references." };
    }
    data.certificateUrls = body.certificateUrls.map((url) => url.trim());
  }

  const optionalText = [
    ["clinicName", 160],
    ["clinicAffiliation", 160],
    ["bio", 2000],
  ];
  for (const [field, max] of optionalText) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== "string" || body[field].trim().length > max) {
        return { error: `${field} must be a string under ${max} characters.` };
      }
      data[field] = body[field].trim();
    }
  }

  if (body.experienceYears !== undefined) {
    const exp = parseNumberInRange(body.experienceYears, 0, 80);
    if (!exp.valid || exp.value === undefined) {
      return { error: "experienceYears must be between 0 and 80." };
    }
    data.experienceYears = exp.value;
  }

  return { data };
}

// Challenge 4: compound query with .skip() / .limit() and pagination metadata.
publicRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const query = { verificationStatus: "approved", isSuspended: false };
    const conditions = [];

    if (typeof req.query.department === "string" && req.query.department.trim()) {
      if (!DEPARTMENTS.includes(req.query.department)) {
        return sendError(res, 400, "Invalid department filter.");
      }
      query.department = req.query.department;
    }

    const minFee = parseNumberInRange(req.query.minFee, 0, 1000000);
    const maxFee = parseNumberInRange(req.query.maxFee, 0, 1000000);
    if (!minFee.valid || !maxFee.valid) {
      return sendError(res, 400, "Fee filters must be valid numbers.");
    }
    if (minFee.value !== undefined || maxFee.value !== undefined) {
      query.consultationFee = {};
      if (minFee.value !== undefined) query.consultationFee.$gte = minFee.value;
      if (maxFee.value !== undefined) query.consultationFee.$lte = maxFee.value;
      if (
        minFee.value !== undefined &&
        maxFee.value !== undefined &&
        minFee.value > maxFee.value
      ) {
        return sendError(res, 400, "minFee cannot be greater than maxFee.");
      }
    }

    if (typeof req.query.location === "string" && req.query.location.trim()) {
      conditions.push({ location: { $regex: escapeText(req.query.location.trim()), $options: "i" } });
    }

    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const pattern = escapeText(req.query.search.trim());
      conditions.push({
        $or: [
          { name: { $regex: pattern, $options: "i" } },
          { specialty: { $regex: pattern, $options: "i" } },
          { department: { $regex: pattern, $options: "i" } },
          { clinicName: { $regex: pattern, $options: "i" } },
        ],
      });
    }

    if (conditions.length > 0) {
      query.$and = conditions;
    }

    const sortMap = {
      fee_asc: { consultationFee: 1, ratingAverage: -1 },
      fee_desc: { consultationFee: -1, ratingAverage: -1 },
      rating_desc: { ratingAverage: -1, ratingCount: -1 },
      newest: { createdAt: -1 },
    };
    const sort = sortMap[req.query.sort] || sortMap.newest;
    const { page, limit, skip } = parsePagination(
      req.query,
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE
    );

    const [total, doctors] = await Promise.all([
      Doctor.countDocuments(query),
      Doctor.find(query).sort(sort).skip(skip).limit(limit).lean(),
    ]);

    const totalPages = Math.ceil(total / limit);
    return res.json({
      doctors: doctors.map((doctor) => publicDoctor(doctor, null, { includeSensitive: false })),
      pagination: {
        total,
        page,
        limit,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    });
  })
);

const listDepartments = asyncHandler(async (_, res) => {
  const counts = await Doctor.aggregate([
    { $match: { verificationStatus: "approved", isSuspended: false } },
    { $group: { _id: "$department", count: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((item) => [item._id, item.count]));
  return res.json({
    departments: DEPARTMENTS.map((name) => ({
      name,
      doctorCount: countMap.get(name) || 0,
    })),
  });
});

publicRouter.get("/departments", listDepartments);
departmentsRouter.get("/", listDepartments);

// Operator: view own doctor application/profile.
publicRouter.get(
  "/me",
  verifyToken,
  requireRole("operator"),
  asyncHandler(async (req, res) => {
    if (!req.doctor) {
      return sendError(res, 404, "No doctor application found for this account.");
    }
    return res.json({ doctor: publicDoctor(req.doctor, null, { includeSensitive: true }) });
  })
);

// Operator: create or resubmit a doctor application. Name/email/image come from session.
publicRouter.post(
  "/apply",
  verifyToken,
  requireRole("operator"),
  asyncHandler(async (req, res) => {
    const { data, error } = validateDoctorApplication(req.body);
    if (error) return sendError(res, 400, error);

    const user = await User.findById(req.user.id).lean();
    if (!user) return sendError(res, 401, "Your account could not be found.");

    const payload = {
      ...data,
      userId: req.user.id,
      name: user.name || req.body.name || "",
      email: user.email,
      phone: user.phone || "",
      image: user.image || "",
      verificationStatus: "pending",
      verificationNote: "",
      isSuspended: false,
    };

    const existing = await Doctor.findOne({ userId: req.user.id });
    if (existing) {
      // Never let an application overwrite an approved verification badge.
      if (existing.verificationStatus === "approved") {
        return sendError(res, 409, "Your doctor profile is already verified. Use profile update instead.");
      }
      const updated = await Doctor.findByIdAndUpdate(
        existing._id,
        { $set: payload },
        { new: true, runValidators: true }
      );
      return res.json({ doctor: publicDoctor(updated, null, { includeSensitive: true }) });
    }

    const doctor = await Doctor.create(payload);
    return res.status(201).json({ doctor: publicDoctor(doctor, null, { includeSensitive: true }) });
  })
);

publicRouter.patch(
  "/me",
  verifyToken,
  requireRole("operator"),
  asyncHandler(async (req, res) => {
    if (!req.doctor) return sendError(res, 404, "Doctor application not found.");
    if (req.doctor.verificationStatus !== "approved") {
      return sendError(res, 403, "Only verified doctors can edit their public profile.");
    }
    const { data, error } = validateDoctorApplication(req.body, { partial: true });
    if (error) return sendError(res, 400, error);
    if (Object.keys(data).length === 0) {
      return sendError(res, 400, "No valid fields to update.");
    }
    const updated = await Doctor.findByIdAndUpdate(
      req.doctor._id,
      { $set: data },
      { new: true, runValidators: true }
    );
    return res.json({ doctor: publicDoctor(updated, null, { includeSensitive: true }) });
  })
);

publicRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid doctor ID.");
    const doctor = await Doctor.findOne({
      _id: req.params.id,
      verificationStatus: "approved",
      isSuspended: false,
    }).lean();
    if (!doctor) return sendError(res, 404, "Doctor not found.");
    return res.json({ doctor: publicDoctor(doctor, null, { includeSensitive: false }) });
  })
);

// ---------- Admin doctor verification & management ----------
adminRouter.use(verifyToken, requireRole("admin"));
const ADMIN_DOCTOR_VIEW = { includeSensitive: true };

adminRouter.get("/", asyncHandler(async (req, res) => {
  const query = {};
  if (VERIFICATION_STATUSES.includes(req.query.status)) {
    query.verificationStatus = req.query.status;
  }
  const doctors = await Doctor.find(query).sort({ createdAt: -1 }).lean();
  return res.json({ doctors: doctors.map((doctor) => publicDoctor(doctor, null, ADMIN_DOCTOR_VIEW)) });
}));

adminRouter.get("/:id", asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid doctor ID.");
  const doctor = await Doctor.findById(req.params.id).lean();
  if (!doctor) return sendError(res, 404, "Doctor not found.");
  return res.json({ doctor: publicDoctor(doctor, null, ADMIN_DOCTOR_VIEW) });
}));

adminRouter.patch("/:id/verify", asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid doctor ID.");
  if (!VERIFICATION_STATUSES.includes(req.body.status)) {
    return sendError(res, 400, "status must be pending, approved, or rejected.");
  }
  const doctor = await Doctor.findById(req.params.id);
  if (!doctor) return sendError(res, 404, "Doctor not found.");

  doctor.verificationStatus = req.body.status;
  doctor.verificationNote = typeof req.body.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
  doctor.verifiedAt = req.body.status === "approved" ? new Date() : null;
  doctor.isSuspended = false;
  await doctor.save();

  return res.json({ doctor: publicDoctor(doctor, null, ADMIN_DOCTOR_VIEW) });
}));

adminRouter.patch("/:id/suspend", asyncHandler(async (req, res) => {
  if (!isValidObjectId(req.params.id)) return sendError(res, 400, "Invalid doctor ID.");
  if (typeof req.body.isSuspended !== "boolean") {
    return sendError(res, 400, "isSuspended must be a boolean.");
  }
  const doctor = await Doctor.findByIdAndUpdate(
    req.params.id,
    { $set: { isSuspended: req.body.isSuspended } },
    { new: true, runValidators: true }
  );
  if (!doctor) return sendError(res, 404, "Doctor not found.");
  return res.json({ doctor: publicDoctor(doctor, null, ADMIN_DOCTOR_VIEW) });
}));

module.exports = { publicRouter, adminRouter, departmentsRouter };

