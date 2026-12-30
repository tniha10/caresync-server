const mongoose = require("mongoose");

function sendError(res, status, message, extra = {}) {
  return res.status(status).json({ message, ...extra });
}

function asyncHandler(fn) {
  return function (req, res, next) {
    return Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isValidObjectId(value) {
  return typeof value === "string" && mongoose.isValidObjectId(value);
}

function escapeText(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parsePagination(query, defaultLimit = 9, maxLimit = 50) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

function isDuplicateKeyError(error) {
  return Boolean(error && (error.code === 11000 || error.code === 11001));
}

function nonEmptyString(value, maxLength = 500) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
}

function parseNumberInRange(value, min, max) {
  if (value === undefined || value === null || value === "") return { valid: true, value: undefined };
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) return { valid: false };
  return { valid: true, value: number };
}

module.exports = {
  sendError,
  asyncHandler,
  isValidObjectId,
  escapeText,
  parsePagination,
  isDuplicateKeyError,
  nonEmptyString,
  parseNumberInRange,
};
