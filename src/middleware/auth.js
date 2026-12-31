const { createRemoteJWKSet, jwtVerify } = require("jose");
const User = require("../models/User");
const Doctor = require("../models/Doctor");
const { sendError } = require("../utils/http");

// Better Auth signs the JWT; the API verifies it against the client's JWKS.
const getAuthBaseUrl = () =>
  (process.env.AUTH_BASE_URL || "http://localhost:3000").replace(/\/$/, "");

let jwksUrl = "";
let jwks = null;
function getJwks() {
  const base = getAuthBaseUrl();
  if (!jwks || jwksUrl !== base) {
    jwksUrl = base;
    jwks = createRemoteJWKSet(new URL(`${base}/api/auth/jwks`));
  }
  return jwks;
}

async function authenticateRequest(req, res, { required = true } = {}) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    if (required) {
      sendError(res, 401, "Please sign in to continue.");
      return false;
    }
    return true;
  }

  try {
    const base = getAuthBaseUrl();
    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: base,
      audience: base,
      algorithms: ["EdDSA", "RS256", "RS512", "ES256", "ES512"],
    });

    const userId = payload.sub || payload.id;
    const user = await User.findById(userId).lean();

    if (!user) {
      sendError(res, 401, "Your account could not be found.");
      return false;
    }

    if (user.isBlocked) {
      sendError(res, 403, "Your account has been blocked. Please contact CareSync support.");
      return false;
    }

    const role = user.role || "user";

    req.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      image: user.image || "",
      phone: user.phone || "",
      bio: user.bio || "",
      role,
    };

    // Doctor identity and clinic affiliation always come from the authenticated
    // session, never from a client-supplied doctorId.
    if (role === "operator") {
      const doctor = await Doctor.findOne({ userId: req.user.id }).lean();
      req.doctor = doctor || null;
      if (doctor && doctor.isSuspended) {
        sendError(res, 403, "Your operator account is suspended. Contact CareSync support.");
        return false;
      }
    }

    return true;
  } catch (error) {
    if (error && error.code === "ERR_JWT_EXPIRED") {
      sendError(res, 401, "Your session has expired. Please sign in again.");
      return false;
    }
    sendError(res, 401, "Your session is invalid. Please sign in again.");
    return false;
  }
}

async function verifyToken(req, res, next) {
  const ok = await authenticateRequest(req, res, { required: true });
  if (ok) return next();
}

async function optionalVerifyToken(req, res, next) {
  const ok = await authenticateRequest(req, res, { required: false });
  if (ok) return next();
}

function requireRole(...roles) {
  return function (req, res, next) {
    if (!req.user || !roles.includes(req.user.role)) {
      return sendError(res, 403, "You do not have permission to perform this action.");
    }
    return next();
  };
}

function requireDoctorProfile(req, res, next) {
  if (!req.doctor) {
    return sendError(res, 403, "Submit a doctor application before using operator tools.");
  }
  if (req.doctor.verificationStatus !== "approved") {
    return sendError(res, 403, "Your doctor profile must be verified before managing schedules.");
  }
  return next();
}

module.exports = { verifyToken, optionalVerifyToken, requireRole, requireDoctorProfile };