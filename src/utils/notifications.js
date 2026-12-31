/**
 * Integration-ready contact notification sender.
 *
 * Supported providers (configure one):
 * - Resend: set RESEND_API_KEY and CONTACT_NOTIFY_TO (and optionally CONTACT_NOTIFY_FROM)
 * - SMTP:   set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, CONTACT_NOTIFY_TO, CONTACT_NOTIFY_FROM
 *           and install the optional "nodemailer" package.
 *
 * If no provider is configured, notifications are skipped and the ticket is
 * still stored. This function NEVER reports "sent" unless a provider confirms.
 */

function getNotifyTo() {
  const value = process.env.CONTACT_NOTIFY_TO || process.env.SUPPORT_NOTIFICATION_EMAIL;
  return typeof value === "string" ? value.trim() : "";
}

function getNotifyFrom() {
  const value = process.env.CONTACT_NOTIFY_FROM || "CareSync <no-reply@caresync.local>";
  return typeof value === "string" && value.trim() ? value.trim() : "CareSync <no-reply@caresync.local>";
}

function buildMessage(ticket) {
  const subject = `[CareSync Support] ${ticket.subject || "New support ticket"}`;
  const text = [
    "A new CareSync support ticket was submitted.",
    "",
    `Ticket ID: ${ticket._id || ticket.id || ""}`,
    `Name: ${ticket.name || ""}`,
    `Email: ${ticket.email || ""}`,
    `Subject: ${ticket.subject || ""}`,
    `Status: ${ticket.status || "open"}`,
    `Created: ${ticket.createdAt ? new Date(ticket.createdAt).toISOString() : ""}`,
    "",
    "Message:",
    ticket.message || "",
  ].join("\n");

  const html = `<h2>New CareSync support ticket</h2>
    <p><strong>Ticket ID:</strong> ${escapeHtml(String(ticket._id || ticket.id || ""))}</p>
    <p><strong>Name:</strong> ${escapeHtml(ticket.name || "")}</p>
    <p><strong>Email:</strong> ${escapeHtml(ticket.email || "")}</p>
    <p><strong>Subject:</strong> ${escapeHtml(ticket.subject || "")}</p>
    <p><strong>Status:</strong> ${escapeHtml(ticket.status || "open")}</p>
    <p><strong>Message:</strong></p>
    <pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(ticket.message || "")}</pre>`;

  return { subject, text, html };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendViaResend({ ticket, to, from, apiKey }) {
  const { subject, text, html } = buildMessage(ticket);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      reply_to: ticket.email || undefined,
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { sent: false, provider: "resend", error: data?.message || `Resend returned ${response.status}.` };
  }
  if (!data?.id) {
    return { sent: false, provider: "resend", error: "Resend did not return a message id." };
  }
  return { sent: true, provider: "resend", id: data.id };
}

async function sendViaSmtp({ ticket, to, from }) {
  let nodemailer;
  try {
    // Optional dependency: only used when SMTP is explicitly configured.
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    nodemailer = require("nodemailer");
  } catch {
    return {
      sent: false,
      provider: "smtp",
      error: "SMTP is configured but the optional \"nodemailer\" package is not installed.",
    };
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const secure = String(process.env.SMTP_SECURE || "").toLowerCase() === "true" || port === 465;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" }
      : undefined,
  });

  const { subject, text, html } = buildMessage(ticket);
  const info = await transporter.sendMail({
    from,
    to,
    replyTo: ticket.email || undefined,
    subject,
    text,
    html,
  });

  if (!info?.messageId) {
    return { sent: false, provider: "smtp", error: "SMTP transport did not confirm message delivery." };
  }
  return { sent: true, provider: "smtp", id: info.messageId };
}

async function sendContactNotification(ticket) {
  const to = getNotifyTo();
  const from = getNotifyFrom();

  if (process.env.RESEND_API_KEY) {
    if (!to) {
      return { sent: false, provider: "resend", error: "RESEND_API_KEY is set but CONTACT_NOTIFY_TO is missing." };
    }
    return sendViaResend({ ticket, to, from, apiKey: process.env.RESEND_API_KEY });
  }

  if (process.env.SMTP_HOST) {
    if (!to) {
      return { sent: false, provider: "smtp", error: "SMTP_HOST is set but CONTACT_NOTIFY_TO is missing." };
    }
    return sendViaSmtp({ ticket, to, from });
  }

  return {
    sent: false,
    provider: null,
    skipped: true,
    reason: "No email provider configured. Ticket was stored for admin dashboard review.",
  };
}

module.exports = { sendContactNotification };
