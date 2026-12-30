const mongoose = require("mongoose");

const contactTicketSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 180 },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    message: { type: String, required: true, trim: true, maxlength: 3000 },
    status: { type: String, enum: ["open", "resolved"], default: "open" },
  },
  { timestamps: true, versionKey: false }
);

module.exports = mongoose.models.ContactTicket || mongoose.model("ContactTicket", contactTicketSchema);
