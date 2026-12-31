require("dotenv").config({ quiet: true });

const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const { connectToDatabase } = require("./config/db");

const {
  publicRouter: publicDoctorsRouter,
  adminRouter: adminDoctorsRouter,
  departmentsRouter,
} = require("./routes/doctors");
const slotsRouter = require("./routes/slots");
const {
  patientRouter: patientAppointmentsRouter,
  operatorRouter: operatorAppointmentsRouter,
  adminRouter: adminAppointmentsRouter,
} = require("./routes/appointments");
const { operatorRouter: operatorAnalyticsRouter, adminRouter: adminAnalyticsRouter } = require("./routes/analytics");
const {
  router: paymentsRouter,
  callbackRouter: paymentCallbackRouter,
  handleWebhook,
} = require("./routes/payments");
const {
  transactionsRouter,
  appointmentsRouter: adminCancelRouter,
  contactRouter: adminContactRouter,
  statsRouter: adminStatsRouter,
} = require("./routes/admin");
const usersRouter = require("./routes/users");
const uploadsRouter = require("./routes/uploads");
const aiRouter = require("./routes/ai");
const contactRouter = require("./routes/contact");

const app = express();
const PORT = process.env.PORT || 5000;

const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:3000")
  .split(",")
  .map((url) => url.trim().replace(/\/+$/, ""));

app.disable("x-powered-by");

// Trust proxy controls how Express derives req.ip from X-Forwarded-For.
// Set TRUST_PROXY to a number (hop count), "true"/"false", or a subnet.
// Default "1" suits a single reverse proxy (common in managed hosting).
const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv === undefined || trustProxyEnv === "") {
  app.set("trust proxy", 1);
} else if (trustProxyEnv === "false" || trustProxyEnv === "0") {
  app.set("trust proxy", false);
} else if (trustProxyEnv === "true") {
  app.set("trust proxy", true);
} else {
  const asNumber = Number(trustProxyEnv);
  app.set("trust proxy", Number.isFinite(asNumber) ? asNumber : trustProxyEnv);
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) {
        return callback(null, true);
      }
      return callback(new Error("Origin not allowed by CORS"));
    },
  })
);

// Ensure MongoDB is connected before handling API requests.
app.use("/api", async (_, res, next) => {
  try {
    await connectToDatabase();
    return next();
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    return res.status(503).json({ message: "Database is not connected." });
  }
});

app.get("/api/health", (_, res) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ message: "Database is not connected." });
  }
  return res.json({ message: "CareSync API is running." });
});

// Stripe needs the raw body for HMAC signature verification.
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json", limit: "256kb" }),
  handleWebhook
);

// 8mb accommodates base64-encoded document uploads (validated to 5MB decoded on the server).
app.use(express.json({ limit: "8mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

// Gateway callbacks (verified with the gateway's backend validation API).
app.use("/api/payments", paymentCallbackRouter);

// Public catalog
app.use("/api/doctors", publicDoctorsRouter);
app.use("/api/departments", departmentsRouter);
app.use("/api/slots", slotsRouter);
app.use("/api/contact", contactRouter);
app.use("/api/ai", aiRouter);

// Patient, operator and admin APIs (JWT role middleware inside each router)
app.use("/api/appointments/operator", operatorAppointmentsRouter);
app.use("/api/appointments", patientAppointmentsRouter);
app.use("/api/analytics/operator", operatorAnalyticsRouter);
app.use("/api/analytics/admin", adminAnalyticsRouter);
app.use("/api/admin/doctors", adminDoctorsRouter);
app.use("/api/admin/appointments", adminAppointmentsRouter);
app.use("/api/admin/appointments", adminCancelRouter);
app.use("/api/admin/transactions", transactionsRouter);
app.use("/api/admin/contact", adminContactRouter);
app.use("/api/admin/stats", adminStatsRouter);
app.use("/api/users", usersRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/payments", paymentsRouter);

app.use("/api", (_, res) => res.status(404).json({ message: "API route not found." }));

app.use((error, _, res, __) => {
  console.error(error);

  if (error.message === "Origin not allowed by CORS") {
    return res.status(403).json({ message: error.message });
  }
  if (error.name === "ValidationError") {
    return res.status(400).json({ message: error.message });
  }
  if (error.name === "CastError") {
    return res.status(400).json({ message: "Invalid ID in request." });
  }
  if (error.type === "entity.too.large") {
    return res.status(413).json({ message: "The request body is too large." });
  }
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ message: "The request body is not valid JSON." });
  }
  if (error.status && error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({ message: error.message });
  }
  return res.status(500).json({ message: "Something went wrong. Please try again." });
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`CareSync API running on port ${PORT}`);
  });

  const shutdown = () => {
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { app };
