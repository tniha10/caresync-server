const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const request = require("supertest");

// Fake DB connectivity and JWT middleware so route logic can be verified
// without live MongoDB or a running Next.js JWKS endpoint.
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/caresync-test";

const dbPath = require.resolve("../src/config/db");
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { connectToDatabase: async () => mongoose.connection },
};

const state = { user: null, doctor: null };
const authPath = require.resolve("../src/middleware/auth");
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: {
    verifyToken: (req, res, next) => {
      if (!state.user) return res.status(401).json({ message: "Please sign in to continue." });
      req.user = state.user;
      req.doctor = state.doctor;
      return next();
    },
    optionalVerifyToken: (req, _res, next) => {
      if (state.user) {
        req.user = state.user;
        req.doctor = state.doctor;
      }
      return next();
    },
    requireRole: (...roles) => (req, res, next) =>
      roles.includes(req.user?.role)
        ? next()
        : res.status(403).json({ message: "You do not have permission to perform this action." }),
    requireDoctorProfile: (req, res, next) =>
      req.doctor
        ? next()
        : res.status(403).json({ message: "Doctor profile required." }),
  },
};

const { app } = require("../src/server");
const Doctor = require("../src/models/Doctor");
const Slot = require("../src/models/Slot");
const Appointment = require("../src/models/Appointment");
const ContactTicket = require("../src/models/ContactTicket");
Object.defineProperty(mongoose.connection, "readyState", { get: () => 1, configurable: true });

function queryResult(value) {
  const chain = {
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    lean: () => chain,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  return chain;
}

function stub(target, method, replacement, t) {
  const original = target[method];
  target[method] = replacement;
  t.after(() => {
    target[method] = original;
  });
}

const sampleDoctor = {
  _id: new mongoose.Types.ObjectId(),
  userId: "doctor-user-1",
  name: "Dr. Sample Cardiologist",
  department: "Cardiology",
  specialty: "Preventive Cardiology",
  location: "Dhaka",
  consultationFee: 45,
  ratingAverage: 4.8,
  ratingCount: 12,
  verificationStatus: "approved",
  isSuspended: false,
  licenseNumber: "SAMPLE-123",
};

test("GET /api/health reports CareSync", async () => {
  const res = await request(app).get("/api/health");
  assert.equal(res.status, 200);
  assert.match(res.body.message, /CareSync/);
});

test("Challenge 3: protected routes reject unauthenticated requests with 401", async () => {
  state.user = null;
  for (const route of ["/api/appointments", "/api/slots", "/api/analytics/operator", "/api/admin/stats"]) {
    const res = await request(app).get(route);
    assert.equal(res.status, 401, `${route} should require authentication`);
  }
});

test("Challenge 3: role enforcement rejects wrong role with 403", async () => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  state.doctor = null;
  const adminRes = await request(app).get("/api/admin/stats");
  assert.equal(adminRes.status, 403);

  const operatorRes = await request(app).get("/api/analytics/operator");
  assert.equal(operatorRes.status, 403);

  state.user = { id: "admin-1", role: "admin", name: "Admin" };
  const bookingRes = await request(app).post("/api/appointments").send({ slotId: "507f1f77bcf86cd799439011" });
  assert.equal(bookingRes.status, 403);
  state.user = null;
});

test("Challenge 4: doctor search applies compound filters, sorting and skip/limit pagination", async (t) => {
  let capturedQuery = null;
  let capturedSkip = null;
  let capturedLimit = null;

  stub(Doctor, "countDocuments", async (query) => {
    capturedQuery = query;
    return 14;
  }, t);
  stub(Doctor, "find", (query) => {
    capturedQuery = query;
    return {
      sort: () => ({
        skip: (value) => {
          capturedSkip = value;
          return {
            limit: (limitValue) => {
              capturedLimit = limitValue;
              return queryResult([sampleDoctor]);
            },
          };
        },
      }),
    };
  }, t);

  const res = await request(app).get(
    "/api/doctors?department=Cardiology&minFee=30&maxFee=60&location=Dha&sort=fee_asc&page=2&limit=5"
  );

  assert.equal(res.status, 200);
  assert.equal(res.body.doctors.length, 1);
  assert.deepEqual(res.body.pagination, {
    total: 14,
    page: 2,
    limit: 5,
    totalPages: 3,
    hasNext: true,
    hasPrev: true,
  });
  assert.equal(capturedQuery.department, "Cardiology");
  assert.deepEqual(capturedQuery.consultationFee, { $gte: 30, $lte: 60 });
  assert.equal(capturedQuery.verificationStatus, "approved");
  assert.equal(capturedQuery.$and.length, 1);
  assert.match(capturedQuery.$and[0].location.$regex, /Dha/);
  assert.equal(capturedSkip, 5);
  assert.equal(capturedLimit, 5);
});

test("Challenge 1: operator analytics uses $match, $group and $project scoped to the session doctor", async (t) => {
  state.user = { id: "doctor-user-1", role: "operator", name: "Dr. Sample" };
  state.doctor = sampleDoctor;

  let capturedPipeline = null;
  stub(Appointment, "aggregate", async (pipeline) => {
    capturedPipeline = JSON.parse(JSON.stringify(pipeline));
    return [
      {
        summary: [{ totalAppointments: 7, completedAppointments: 5, activeAppointments: 1, totalRevenue: 315, averageRating: 4.8 }],
        monthlyVolume: [{ month: "2026-12", appointments: 7, revenue: 315 }],
        doctorRatings: [{ doctorId: String(sampleDoctor._id), doctorName: sampleDoctor.name, averageRating: 4.8, ratingCount: 4 }],
        recentFeedback: [{ rating: 5, feedback: "Helpful" }],
      },
    ];
  }, t);

  const res = await request(app).get("/api/analytics/operator");
  assert.equal(res.status, 200);
  assert.equal(res.body.totalRevenue, 315);
  assert.equal(res.body.doctorId, String(sampleDoctor._id));
  assert.equal(res.body.monthlyVolume[0].appointments, 7);

  const stages = capturedPipeline.flatMap((stage) =>
    stage.$facet ? Object.values(stage.$facet).flatMap((pipe) => pipe.map((s) => Object.keys(s)[0])) : Object.keys(stage)
  );
  assert.ok(stages.includes("$match"));
  assert.ok(stages.includes("$group"));
  assert.ok(stages.includes("$project"));
  assert.equal(capturedPipeline[0].$match.doctorId, String(sampleDoctor._id));

  state.user = null;
  state.doctor = null;
});

test("Challenge 2: double-booking is rejected and slot reservation is atomic", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const slotId = new mongoose.Types.ObjectId();
  const today = new Date().toISOString().slice(0, 10);
  const slot = {
    _id: slotId,
    doctorId: sampleDoctor._id,
    date: today,
    startTime: "10:00",
    endTime: "10:30",
    fee: 45,
    mode: "Online",
    status: "reserved",
    patientId: "patient-1",
    appointmentId: null,
    save: async () => {},
  };

  let updateFilter = null;
  let released = false;
  stub(Slot, "findOneAndUpdate", async (filter) => {
    updateFilter = filter;
    return slot;
  }, t);
  stub(Slot, "updateOne", async () => {
    released = true;
  }, t);
  stub(Doctor, "findOne", () => queryResult(sampleDoctor), t);
  stub(Appointment, "findOne", () => queryResult({ _id: new mongoose.Types.ObjectId() }), t);

  const res = await request(app).post("/api/appointments").send({ slotId: String(slotId) });
  assert.equal(res.status, 409);
  assert.match(res.body.message, /already been booked/i);
  assert.deepEqual(updateFilter, { _id: String(slotId), status: "available" });
  assert.equal(released, true, "reserved slot must be released when booking fails");
  state.user = null;
});

test("Operator slot creation derives doctorId from session and rejects spoofed doctorId", async (t) => {
  state.user = { id: "doctor-user-1", role: "operator", name: "Dr. Sample" };
  state.doctor = sampleDoctor;

  const futureDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const spoofed = await request(app).post("/api/slots").send({
    doctorId: String(new mongoose.Types.ObjectId()),
    date: futureDate,
    startTime: "09:00",
    endTime: "09:30",
    fee: 45,
    mode: "Online",
  });
  assert.equal(spoofed.status, 403);

  let createdDoc = null;
  stub(Slot, "findOne", () => queryResult(null), t);
  stub(Slot, "create", async (doc) => {
    createdDoc = doc;
    return { ...doc, _id: new mongoose.Types.ObjectId() };
  }, t);

  const res = await request(app).post("/api/slots").send({
    date: futureDate,
    startTime: "09:00",
    endTime: "09:30",
    fee: 45,
    mode: "Online",
  });
  assert.equal(res.status, 201);
  assert.equal(String(createdDoc.doctorId), String(sampleDoctor._id));
  assert.equal(createdDoc.status, "available");
  state.user = null;
  state.doctor = null;
});

test("AI assistant honestly reports missing configuration and allows guest access", async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  state.user = null;

  const status = await request(app).get("/api/ai/status");
  assert.equal(status.body.configured, false);

  const res = await request(app).post("/api/ai/chat").send({ message: "I have a skin rash" });
  assert.equal(res.status, 503);
  assert.match(res.body.message, /not configured/i);
  assert.match(res.body.disclaimer, /not a medical diagnosis/i);

  // When not configured, the API should still fail safely (no fake guidance).
  const stillMissing = await request(app).post("/api/ai/chat").send({ message: "hi" });
  assert.equal(stillMissing.status, 503);
});

test("Contact ticket validates input and stores support requests for guests", async (t) => {
  state.user = null;
  const invalid = await request(app)
    .post("/api/contact")
    .send({ name: "A", email: "bad-email", subject: "Help", message: "Hello" });
  assert.equal(invalid.status, 400);

  stub(ContactTicket, "create", async (doc) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
    status: "open",
    createdAt: new Date(),
  }), t);

  const valid = await request(app).post("/api/contact").send({
    name: "Test Patient",
    email: "patient@example.com",
    subject: "Appointment question",
    message: "I need help rescheduling my visit.",
  });
  assert.equal(valid.status, 201);
  assert.equal(valid.body.ticket.status, "open");
});
const Transaction = require("../src/models/Transaction");

test("Patient cannot cancel another patient's appointment (ownership enforced)", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  stub(Appointment, "findOne", () => queryResult(null), t);

  const res = await request(app)
    .patch(`/api/appointments/me/${new mongoose.Types.ObjectId()}/cancel`)
    .send({ reason: "No longer needed" });

  assert.equal(res.status, 404);
  state.user = null;
});

test("Patient cancellation blocks in-progress appointments and handles unpaid pending cancellation", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const id = new mongoose.Types.ObjectId();

  const inProgress = {
    _id: id,
    patientId: "patient-1",
    doctorId: sampleDoctor._id,
    status: "in-progress",
    paymentStatus: "paid",
  };
  stub(Appointment, "findOne", () => queryResult(inProgress), t);
  const blocked = await request(app).patch(`/api/appointments/me/${id}/cancel`).send({ reason: "x" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /cannot be cancelled/i);
  state.user = null;
});

test("Patient unpaid pending cancellation releases slot and cancels pending transactions", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const appointment = {
    _id: new mongoose.Types.ObjectId(),
    patientId: "patient-1",
    doctorId: sampleDoctor._id,
    slotId: new mongoose.Types.ObjectId(),
    date: "2026-12-31",
    startTime: "10:00",
    endTime: "10:30",
    mode: "Online",
    fee: 45,
    currency: "usd",
    status: "pending",
    paymentStatus: "unpaid",
    save: async function () { return this; },
    toObject() { return { ...this }; },
  };

  let slotReleased = false;
  let txCancelled = false;
  stub(Appointment, "findOne", () => queryResult(appointment), t);
  stub(Slot, "updateOne", async () => { slotReleased = true; return { modifiedCount: 1 }; }, t);
  stub(Transaction, "updateMany", async () => { txCancelled = true; return { modifiedCount: 1 }; }, t);
  stub(Doctor, "find", () => queryResult([sampleDoctor]), t);

  const res = await request(app)
    .patch(`/api/appointments/me/${appointment._id}/cancel`)
    .send({ reason: "Changed plans" });

  assert.equal(res.status, 200);
  assert.equal(appointment.status, "cancelled");
  assert.equal(slotReleased, true);
  assert.equal(txCancelled, true);
  state.user = null;
});

test("Paid SSLCommerz appointment cannot be auto-refunded by patient cancellation", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const appointment = {
    _id: new mongoose.Types.ObjectId(),
    patientId: "patient-1",
    doctorId: sampleDoctor._id,
    slotId: new mongoose.Types.ObjectId(),
    status: "confirmed",
    paymentStatus: "paid",
  };
  stub(Appointment, "findOne", () => queryResult(appointment), t);
  stub(Transaction, "findOne", () => ({
    sort: () => queryResult({ _id: new mongoose.Types.ObjectId(), gateway: "sslcommerz", status: "paid" }),
  }), t);

  const res = await request(app)
    .patch(`/api/appointments/me/${appointment._id}/cancel`)
    .send({ reason: "Need to cancel" });

  assert.equal(res.status, 409);
  assert.match(res.body.message, /manual refund/i);
  state.user = null;
});

test("Document upload validates type/size and rejects invalid payload", async () => {
  state.user = { id: "doctor-user-1", role: "operator", name: "Dr. Sample" };
  state.doctor = sampleDoctor;
  process.env.IMGBB_API_KEY = "test-key";

  const missing = await request(app).post("/api/uploads/document").send({});
  assert.equal(missing.status, 400);
  assert.match(missing.body.message, /PNG|JPG|WebP|PDF/i);

  const bad = await request(app).post("/api/uploads/document").send({ document: "data:application/pdf;base64,AAAA" });
  assert.equal(bad.status, 400);

  delete process.env.IMGBB_API_KEY;
  state.user = null;
  state.doctor = null;
});

test("Protected upload endpoint rejects unauthenticated requests and wrong roles", async () => {
  state.user = null;
  const unauthenticated = await request(app).post("/api/uploads/document").send({ document: "data:image/png;base64,AAAA" });
  assert.equal(unauthenticated.status, 401);

  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const forbidden = await request(app).post("/api/uploads/document").send({ document: "data:image/png;base64,AAAA" });
  assert.equal(forbidden.status, 403);
  state.user = null;
});
const { confirmPaidAppointment } = require("../src/routes/payments");

test("Payment confirmation only transitions non-cancelled, unpaid appointments", async (t) => {
  const appointmentId = new mongoose.Types.ObjectId();
  const patientId = "patient-1";
  let paidTransaction = null;
  let confirmedUpdate = null;

  stub(Transaction, "findOneAndUpdate", async (filter, update) => {
    paidTransaction = { filter, update };
    return { _id: new mongoose.Types.ObjectId(), status: "paid" };
  }, t);
  stub(Appointment, "findOne", () => queryResult({ _id: appointmentId, patientId, fee: 45 }), t);
  stub(Appointment, "findOneAndUpdate", async (filter, update) => {
    confirmedUpdate = { filter, update };
    return { _id: appointmentId, status: "confirmed", paymentStatus: "paid" };
  }, t);
  stub(Slot, "updateOne", async () => ({ modifiedCount: 1 }), t);

  const result = await confirmPaidAppointment({
    appointmentId,
    patientId,
    gateway: "stripe",
    bookingReference: "CS-TEST-REF",
    transactionId: "pi_test",
    gatewaySessionId: "cs_test",
    amount: 45,
    currency: "usd",
  });

  assert.equal(result.confirmed, true);
  assert.equal(paidTransaction.update.$set.status, "paid");
  assert.equal(confirmedUpdate.update.$set.status, "confirmed");
  assert.equal(confirmedUpdate.update.$set.paymentStatus, "paid");
  assert.equal(confirmedUpdate.filter.paymentStatus.$ne, "paid");
});

test("Payment status transitions: cancelled appointments are not confirmed or payable", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const id = new mongoose.Types.ObjectId();
  stub(Appointment, "findOne", () => queryResult({
    _id: id,
    patientId: "patient-1",
    status: "cancelled",
    paymentStatus: "unpaid",
  }), t);
  stub(Transaction, "findOneAndUpdate", async () => ({ status: "paid" }), t);
  stub(Transaction, "updateOne", async () => ({ modifiedCount: 1 }), t);
  stub(Appointment, "findOneAndUpdate", async () => null, t);

  const init = await request(app).post("/api/payments/init").send({ appointmentId: String(id) });
  assert.equal(init.status, 400);
  assert.match(init.body.message, /cancelled/i);

  const result = await confirmPaidAppointment({
    appointmentId: id,
    patientId: "patient-1",
    gateway: "stripe",
    bookingReference: "CS-CANCELLED",
    transactionId: "pi_test",
    amount: 45,
    currency: "usd",
  });
  assert.equal(result.confirmed, false);

  state.user = null;
});

test("Admin-only doctor verification and appointment cancellation enforce role authorization", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  const id = new mongoose.Types.ObjectId();
  const forbidden = await request(app)
    .patch(`/api/admin/doctors/${id}/verify`)
    .send({ status: "approved" });
  assert.equal(forbidden.status, 403);

  const forbiddenCancel = await request(app)
    .patch(`/api/admin/appointments/${id}/cancel`)
    .send({});
  assert.equal(forbiddenCancel.status, 403);

  state.user = { id: "admin-1", role: "admin", name: "Admin" };
  stub(Doctor, "findById", () => ({
    save: async function () { return this; },
  }), t);
  const approved = await request(app)
    .patch(`/api/admin/doctors/${id}/verify`)
    .send({ status: "approved", note: "Verified" });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.doctor.verificationStatus, "approved");

  state.user = null;
});
const Stripe = require("stripe");

test("Paid Stripe cancellation performs real refund call before marking refunded", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
  process.env.STRIPE_SECRET_KEY = "sk_test_mock_key";
  const appointment = {
    _id: new mongoose.Types.ObjectId(),
    patientId: "patient-1",
    doctorId: sampleDoctor._id,
    slotId: new mongoose.Types.ObjectId(),
    date: "2026-12-31",
    startTime: "10:00",
    endTime: "10:30",
    mode: "Online",
    fee: 45,
    currency: "usd",
    status: "confirmed",
    paymentStatus: "paid",
    save: async function () { return this; },
    toObject() { return { ...this }; },
  };

  let refundCalled = false;
  const refundsProto = Object.getPrototypeOf(new Stripe("sk_test_mock_key").refunds);
  const originalRefundCreate = refundsProto.create;
  refundsProto.create = async () => {
    refundCalled = true;
    return { id: "re_mock", status: "succeeded" };
  };
  t.after(() => {
    refundsProto.create = originalRefundCreate;
    delete process.env.STRIPE_SECRET_KEY;
  });

  const refundedTransaction = {
    _id: new mongoose.Types.ObjectId(),
    gateway: "stripe",
    status: "paid",
    transactionId: "pi_mock",
    save: async function () { return this; },
  };
  stub(Transaction, "findOne", () => ({
    sort: () => queryResult(refundedTransaction),
  }), t);
  stub(Appointment, "findOne", () => queryResult(appointment), t);
  stub(Slot, "updateOne", async () => ({ modifiedCount: 1 }), t);
  stub(Transaction, "updateMany", async () => ({ modifiedCount: 0 }), t);
  stub(Doctor, "find", () => queryResult([sampleDoctor]), t);

  const res = await request(app)
    .patch(`/api/appointments/me/${appointment._id}/cancel`)
    .send({ reason: "Cannot attend" });

  assert.equal(res.status, 200, res.body.message);
  assert.equal(refundCalled, true, "real Stripe refund call must be attempted");
  assert.equal(refundedTransaction.status, "refunded");
  assert.equal(appointment.paymentStatus, "refunded");
  assert.equal(appointment.status, "cancelled");
  state.user = null;
});
test("Guest AI assistant enforces rate limiting for abuse protection", async (t) => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";

  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 400 });
  stub(Doctor, "find", () => queryResult([]), t);
  t.after(() => {
    global.fetch = originalFetch;
    delete process.env.GEMINI_API_KEY;
  });

  state.user = null;
  const ip = "203.0.113.42";
  let sawProviderError = false;
  let sawRateLimit = false;
  for (let i = 0; i < 21; i += 1) {
    const res = await request(app)
      .post("/api/ai/chat")
      .set("X-Forwarded-For", ip)
      .send({ message: "I have a mild headache" });
    if (res.status === 502) sawProviderError = true;
    if (res.status === 429) {
      sawRateLimit = true;
      assert.match(res.body.message, /too many assistant requests/i);
      break;
    }
  }
  assert.equal(sawProviderError, true, "guest requests should reach the rate-limited provider path");
  assert.equal(sawRateLimit, true, "guest abuse must be rate limited with 429");
});
