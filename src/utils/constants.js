const DEPARTMENTS = [
  "Cardiology",
  "Neurology",
  "Pediatrics",
  "Dermatology",
  "Orthopedics",
  "General Medicine",
];

const ROLES = ["user", "operator", "admin"];
const CONSULTATION_MODES = ["In-Person", "Online"];
const APPOINTMENT_STATUSES = ["pending", "confirmed", "in-progress", "completed", "cancelled"];
const PAYMENT_STATUSES = ["unpaid", "pending", "paid", "failed", "refunded"];
const VERIFICATION_STATUSES = ["pending", "approved", "rejected"];

const DEFAULT_PAGE_SIZE = 9;
const MAX_PAGE_SIZE = 50;
const MAX_ADVANCE_DAYS = 90;
const CURRENCY = (process.env.CURRENCY || "usd").toLowerCase();

module.exports = {
  DEPARTMENTS,
  ROLES,
  CONSULTATION_MODES,
  APPOINTMENT_STATUSES,
  PAYMENT_STATUSES,
  VERIFICATION_STATUSES,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_ADVANCE_DAYS,
  CURRENCY,
};
