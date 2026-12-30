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

test("AI assistant honestly reports missing configuration instead of faking guidance", async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  state.user = { id: "patient-1", role: "user", name: "Patient" };

  const status = await request(app).get("/api/ai/status");
  assert.equal(status.body.configured, false);

  const res = await request(app).post("/api/ai/chat").send({ message: "I have a skin rash" });
  assert.equal(res.status, 503);
  assert.match(res.body.message, /not configured/i);
  assert.match(res.body.disclaimer, /not a medical diagnosis/i);
  state.user = null;
});

test("Contact ticket validates input and stores support requests", async (t) => {
  state.user = { id: "patient-1", role: "user", name: "Patient" };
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
  state.user = null;
});
