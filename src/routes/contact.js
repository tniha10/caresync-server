const express = require("express");
const ContactTicket = require("../models/ContactTicket");
const { verifyToken } = require("../middleware/auth");
const { sendError, asyncHandler, nonEmptyString } = require("../utils/http");

const router = express.Router();

router.post("/", verifyToken, asyncHandler(async (req, res) => {
  const { name, email, subject, message } = req.body;
  if (!nonEmptyString(name, 120)) return sendError(res, 400, "Name is required (max 120 characters).");
  if (!nonEmptyString(email, 180) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return sendError(res, 400, "A valid email is required.");
  }
  if (!nonEmptyString(subject, 200)) return sendError(res, 400, "Subject is required (max 200 characters).");
  if (!nonEmptyString(message, 3000)) return sendError(res, 400, "Message is required (max 3000 characters).");

  const ticket = await ContactTicket.create({
    name: name.trim(),
    email: email.trim().toLowerCase(),
    subject: subject.trim(),
    message: message.trim(),
  });
  return res.status(201).json({
    ticket: {
      id: String(ticket._id),
      subject: ticket.subject,
      status: ticket.status,
      createdAt: ticket.createdAt,
    },
  });
}));

module.exports = router;
