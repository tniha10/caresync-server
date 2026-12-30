const mongoose = require("mongoose");

// Shared with Better Auth on the client (`users` collection). Better Auth writes
// string UUIDs and additional session/account fields, hence strict: false.
const userSchema = new mongoose.Schema(
  {
    _id: { type: String },
    name: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    image: { type: String },
    phone: { type: String, default: "" },
    bio: { type: String, default: "" },
    role: { type: String, enum: ["user", "operator", "admin"], default: "user" },
    isBlocked: { type: Boolean, default: false },
  },
  { collection: "users", versionKey: false, strict: false }
);

module.exports = mongoose.models.User || mongoose.model("User", userSchema);
