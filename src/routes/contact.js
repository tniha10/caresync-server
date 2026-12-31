const express = require("express");
const ContactTicket = require("../models/ContactTicket");
const { sendError, asyncHandler, nonEmptyString } = require("../utils/http");
const { createLimiter, enforceRateLimit } = require("../utils/rateLimit");
const { sendContactNotification } = require("../utils/notifications");

const router = express.Router();

const contactLimiter = createLimiter({
  name: "contact",
  windowMs: 15 * 60 * 1000,
  max: 5,
});

router.post("/", asyncHandler(async (req, res) => {
  const limit = await enforceRateLimit(req, res, contactLimiter, { authenticated: false });
  if (limit.limited) {
    return sendError(res, 429, "Too many support requests. Please wait a few minutes before trying again.");
  }

  const { name, email, subject, message, website } = req.body || {};

  // Honeypot field for basic spam protection. Legitimate clients do not send it.
  if (typeof website === "string" && website.trim()) {
    return res.status(201).json({
      ticket: {
        id: "received",
        subject: typeof subject === "string" ? subject.trim().slice(0, 200) : "Support request",
        status: "open",
        createdAt: new Date().toISOString(),
      },
    });
  }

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

  // Best-effort notification. Ticket creation succeeds regardless of email config.
  try {
    const notification = await sendContactNotification(ticket);
    if (notification.sent) {
      console.log(`[contact] notification sent via ${notification.provider} for ticket ${ticket._id}`);
    } else if (notification.skipped) {
      console.info(`[contact] notification skipped for ticket ${ticket._id}: ${notification.reason}`);
    } else {
      console.warn(`[contact] notification not sent for ticket ${ticket._id}: ${notification.error || "unknown error"}`);
    }
  } catch (error) {
    console.warn(`[contact] notification error for ticket ${ticket._id}: ${error.message}`);
  }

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
