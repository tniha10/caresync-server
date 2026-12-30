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

async function verifyToken(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return sendError(res, 401, "Please sign in to continue.");
  }

  try {
    const base = getAuthBaseUrl();
    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: base,
      audience: base,
      algorithms: ["RS256", "RS512", "ES256", "ES512"],
    });

    const userId = payload.sub || payload.id;
    const user = await User.findById(userId).lean();

    if (!user) {
      return sendError(res, 401, "Your account could not be found.");
    }

    if (user.isBlocked) {
      return sendError(res, 403, "Your account has been blocked. Please contact CareSync support.");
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
        return sendError(res, 403, "Your operator account is suspended. Contact CareSync support.");
      }
    }

    return next();
  } catch (error) {
    if (error && error.code === "ERR_JWT_EXPIRED") {
      return sendError(res, 401, "Your session has expired. Please sign in again.");
    }
    return sendError(res, 401, "Your session is invalid. Please sign in again.");
  }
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

module.exports = { verifyToken, requireRole, requireDoctorProfile };
