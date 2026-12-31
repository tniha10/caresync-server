const express = require("express");
const Stripe = require("stripe");
const Appointment = require("../models/Appointment");
const Slot = require("../models/Slot");
const Doctor = require("../models/Doctor");
const User = require("../models/User");
const Transaction = require("../models/Transaction");
const { verifyToken, requireRole } = require("../middleware/auth");
const { CURRENCY } = require("../utils/constants");
const { sendError, asyncHandler, isValidObjectId, isDuplicateKeyError } = require("../utils/http");
const { formatTime12h } = require("../utils/time");

const router = express.Router();
const callbackRouter = express.Router();
router.use(verifyToken, requireRole("user"));

const getClientUrl = () =>
  (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim().replace(/\/$/, "");
const getGateway = () => (process.env.PAYMENT_GATEWAY || "stripe").toLowerCase();
const getStripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw Object.assign(new Error("Stripe is not configured on the server."), { status: 503 });
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
};

function buildBookingReference(appointmentId) {
  return `CS-${String(appointmentId).slice(-8).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
}

function sslBaseUrl(sandbox) {
  return sandbox === false || String(process.env.SSLCOMMERZ_IS_SANDBOX).toLowerCase() === "false"
    ? "https://secure.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
}

async function getPayableAppointment(appointmentId, patientId) {
  if (!isValidObjectId(appointmentId)) return { error: "A valid appointmentId is required." };
  const appointment = await Appointment.findOne({ _id: appointmentId, patientId });
  if (!appointment) return { error: "Appointment not found." };
  if (appointment.status === "cancelled") return { error: "Cancelled appointments cannot be paid." };
  if (appointment.paymentStatus === "paid") return { error: "This appointment is already paid." };
  return { appointment };
}

async function upsertPaidTransaction({
  appointment,
  gateway,
  bookingReference,
  transactionId,
  gatewaySessionId,
  amount,
  currency,
  gatewayResponse,
}) {
  const base = {
    appointmentId: appointment._id,
    patientId: appointment.patientId,
    doctorId: appointment.doctorId,
    gateway,
    bookingReference,
    amount,
    currency,
  };

  try {
    return await Transaction.findOneAndUpdate(
      { gateway, bookingReference },
      {
        $setOnInsert: base,
        $set: {
          status: "paid",
          transactionId: transactionId || bookingReference,
          gatewaySessionId: gatewaySessionId || "",
          verifiedAt: new Date(),
          amount,
          currency,
          gatewayResponse: gatewayResponse || null,
        },
      },
      { upsert: true, new: true }
    );
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    return Transaction.findOneAndUpdate(
      { gateway, bookingReference },
      {
        $set: {
          status: "paid",
          transactionId: transactionId || bookingReference,
          gatewaySessionId: gatewaySessionId || "",
          verifiedAt: new Date(),
          amount,
          currency,
          gatewayResponse: gatewayResponse || null,
        },
      },
      { new: true }
    );
  }
}

// Only a backend-verified gateway callback/confirmation may reach this function.
async function confirmPaidAppointment({
  appointmentId,
  patientId,
  gateway,
  bookingReference,
  transactionId,
  gatewaySessionId,
  amount,
  currency,
  gatewayResponse,
}) {
  const appointment = await Appointment.findOne({
    _id: appointmentId,
    patientId,
    status: { $ne: "cancelled" },
  });
  if (!appointment) return { confirmed: false, reason: "Appointment not found or cancelled." };

  await upsertPaidTransaction({
    appointment,
    gateway,
    bookingReference,
    transactionId,
    gatewaySessionId,
    amount,
    currency,
    gatewayResponse,
  });

  const confirmed = await Appointment.findOneAndUpdate(
    {
      _id: appointment._id,
      status: { $ne: "cancelled" },
      paymentStatus: { $ne: "paid" },
    },
    {
      $set: {
        paymentStatus: "paid",
        status: "confirmed",
        bookingReference,
      },
    },
    { new: true }
  );

  if (!confirmed) {
    await Transaction.updateOne(
      { gateway, bookingReference, status: "paid" },
      { $set: { status: "failed", verifiedAt: null } }
    );
    return { confirmed: false, reason: "Appointment was already paid or cancelled." };
  }

  await Slot.updateOne(
    { appointmentId: appointment._id },
    { $set: { status: "booked", patientId: appointment.patientId } }
  );

  return { confirmed: true, appointment: confirmed };
}

async function markTransactionUnsuccessful({ appointment, gateway, bookingReference, status, gatewayResponse }) {
  await Transaction.findOneAndUpdate(
    { gateway, bookingReference },
    {
      $setOnInsert: {
        appointmentId: appointment._id,
        patientId: appointment.patientId,
        doctorId: appointment.doctorId,
        gateway,
        bookingReference,
        amount: appointment.fee,
        currency: appointment.currency || CURRENCY,
      },
      $set: { status, gatewayResponse: gatewayResponse || null },
    },
    { upsert: true, new: true }
  );
}

async function createStripeCheckout(appointment, patient) {
  const stripe = getStripe();
  const doctor = await Doctor.findById(appointment.doctorId).lean();
  const bookingReference = buildBookingReference(appointment._id);

  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: (appointment.currency || CURRENCY).toLowerCase(),
            product_data: {
              name: `Consultation with Dr. ${doctor?.name || "CareSync Specialist"}`,
              description: `${appointment.mode} consultation on ${appointment.date} at ${formatTime12h(appointment.startTime)}`,
            },
            unit_amount: Math.round(appointment.fee * 100),
          },
          quantity: 1,
        },
      ],
      metadata: {
        appointmentId: String(appointment._id),
        patientId: appointment.patientId,
        doctorId: String(appointment.doctorId),
        bookingReference,
        gateway: "stripe",
      },
      payment_intent_data: {
        metadata: {
          appointmentId: String(appointment._id),
          patientId: appointment.patientId,
          bookingReference,
        },
      },
      success_url: `${getClientUrl()}/payment/success?session_id={CHECKOUT_SESSION_ID}&ref=${encodeURIComponent(bookingReference)}`,
      cancel_url: `${getClientUrl()}/payment/cancel?appointment_id=${appointment._id}`,
    },
    { idempotencyKey: `checkout-${appointment._id}-${appointment.paymentStatus}` }
  );

  return { url: session.url, gateway: "stripe", bookingReference, sessionId: session.id, patient };
}

async function initSslCommerz(appointment, patient) {
  const storeId = process.env.SSLCOMMERZ_STORE_ID;
  const storePass = process.env.SSLCOMMERZ_STORE_PASSWORD;
  if (!storeId || !storePass) {
    throw Object.assign(
      new Error("SSLCommerz sandbox credentials are not configured (SSLCOMMERZ_STORE_ID, SSLCOMMERZ_STORE_PASSWORD)."),
      { status: 503 }
    );
  }

  const doctor = await Doctor.findById(appointment.doctorId).lean();
  const bookingReference = buildBookingReference(appointment._id);
  const sandbox = String(process.env.SSLCOMMERZ_IS_SANDBOX).toLowerCase() !== "false";
  const baseUrl = getClientUrl();

  await markTransactionUnsuccessful({
    appointment,
    gateway: "sslcommerz",
    bookingReference,
    status: "pending",
  });

  const params = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePass,
    total_amount: String(appointment.fee),
    currency: (appointment.currency || "bdt").toUpperCase(),
    tran_id: bookingReference,
    success_url: `${baseUrl}/api/payments/sslcommerz/success`,
    fail_url: `${baseUrl}/api/payments/sslcommerz/fail`,
    cancel_url: `${baseUrl}/api/payments/sslcommerz/cancel`,
    ipn_url: `${baseUrl}/api/payments/sslcommerz/ipn`,
    cus_name: patient.name || "CareSync Patient",
    cus_email: patient.email || "",
    cus_phone: patient.phone || "01700000000",
    cus_add1: patient.location || "N/A",
    cus_city: patient.location || "Dhaka",
    cus_country: "Bangladesh",
    shipping_method: "NO",
    product_name: "Specialist Consultation",
    product_category: "Healthcare",
    product_profile: "general",
    num_of_item: "1",
    product_num: "1",
    product_amount: String(appointment.fee),
    product_vat: "0",
    product_discount: "0",
    emi_option: "0",
    value_a: String(appointment._id),
    value_b: appointment.patientId,
    value_c: String(appointment.doctorId),
    value_d: doctor?.name || "CareSync Specialist",
  });

  let response;
  try {
    response = await fetch(`${sslBaseUrl(sandbox)}/gwprocess/v4/api.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
      signal: AbortSignal.timeout(15000),
    });
  } catch (networkError) {
    await Transaction.updateOne({ gateway: "sslcommerz", bookingReference }, { $set: { status: "failed" } });
    throw Object.assign(new Error("Unable to reach the SSLCommerz payment gateway."), { status: 502 });
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.status !== "SUCCESS" || typeof result.GatewayPageURL !== "string") {
    await Transaction.updateOne({ gateway: "sslcommerz", bookingReference }, { $set: { status: "failed", gatewayResponse: result } });
    throw Object.assign(
      new Error(result.failedreason || "SSLCommerz could not initialize this payment."),
      { status: 502 }
    );
  }

  return {
    url: result.GatewayPageURL,
    gateway: "sslcommerz",
    bookingReference,
    sessionId: result.sessionkey || "",
  };
}

async function validateSslCommerzPayload(payload) {
  const storeId = process.env.SSLCOMMERZ_STORE_ID;
  const storePass = process.env.SSLCOMMERZ_STORE_PASSWORD;
  if (!storeId || !storePass) {
    return { ok: false, status: 503, message: "SSLCommerz credentials are not configured." };
  }
  const { val_id, tran_id } = payload || {};
  if (!val_id || !tran_id) {
    return { ok: false, status: 400, message: "Missing payment validation parameters." };
  }

  const sandbox = String(process.env.SSLCOMMERZ_IS_SANDBOX).toLowerCase() !== "false";
  const url = new URL(`${sslBaseUrl(sandbox)}/validator/api/validationserverAPI.php`);
  url.searchParams.set("val_id", String(val_id));
  url.searchParams.set("store_id", storeId);
  url.searchParams.set("store_passwd", storePass);
  url.searchParams.set("format", "json");

  let result;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return { ok: false, status: 502, message: "SSLCommerz validation service unavailable." };
    result = await response.json();
  } catch {
    return { ok: false, status: 502, message: "SSLCommerz validation service unavailable." };
  }

  if (result.status !== "VALID" || result.tran_id !== tran_id) {
    return { ok: false, status: 400, message: "Payment validation failed or transaction reference mismatch." };
  }

  const transaction = await Transaction.findOne({ gateway: "sslcommerz", bookingReference: tran_id });
  if (!transaction) {
    return { ok: false, status: 404, message: "Transaction record not found." };
  }

  const paidAmount = Number(result.amount || result.total_amount);
  if (!Number.isFinite(paidAmount) || Math.abs(paidAmount - transaction.amount) > 0.01) {
    return { ok: false, status: 400, message: "Paid amount does not match the appointment fee." };
  }

  return { ok: true, result, transaction };
}

// Unified payment initialization endpoint.
router.post(
  "/init",
  asyncHandler(async (req, res) => {
    const { error, appointment } = await getPayableAppointment(req.body.appointmentId, req.user.id);
    if (error) return sendError(res, 400, error);

    const gateway = getGateway();
    if (gateway === "sslcommerz") {
      const result = await initSslCommerz(appointment, req.user);
      return res.json(result);
    }
    const result = await createStripeCheckout(appointment, req.user);
    return res.json(result);
  })
);

// Backwards-compatible Stripe checkout endpoint from the base project.
router.post(
  "/checkout",
  asyncHandler(async (req, res) => {
    const { error, appointment } = await getPayableAppointment(req.body.appointmentId, req.user.id);
    if (error) return sendError(res, 400, error);
    const result = await createStripeCheckout(appointment, req.user);
    return res.json({ url: result.url, bookingReference: result.bookingReference });
  })
);

router.get(
  "/session/:id",
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.retrieve(req.params.id);
    if (session.metadata?.patientId && session.metadata.patientId !== req.user.id) {
      return sendError(res, 403, "You do not have access to this payment session.");
    }
    return res.json({
      id: session.id,
      paymentStatus: session.payment_status,
      status: session.status,
      amountTotal: session.amount_total != null ? session.amount_total / 100 : null,
      currency: session.currency,
      bookingReference: session.metadata?.bookingReference || "",
      appointmentId: session.metadata?.appointmentId || "",
    });
  })
);

router.get(
  "/me",
  asyncHandler(async (req, res) => {
    const transactions = await Transaction.find({ patientId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    const appointmentIds = [...new Set(transactions.map((t) => String(t.appointmentId)))];
    const doctorIds = [...new Set(transactions.map((t) => t.doctorId).filter(Boolean))];
    const [appointments, doctors] = await Promise.all([
      Appointment.find({ _id: { $in: appointmentIds } }).lean(),
      Doctor.find({ _id: { $in: doctorIds } }).lean(),
    ]);
    const appointmentMap = new Map(appointments.map((a) => [String(a._id), a]));
    const doctorMap = new Map(doctors.map((d) => [String(d._id), d]));

    return res.json({
      transactions: transactions.map((t) => {
        const appointment = appointmentMap.get(String(t.appointmentId));
        const doctor = doctorMap.get(String(t.doctorId));
        return {
          id: String(t._id),
          gateway: t.gateway,
          bookingReference: t.bookingReference,
          transactionId: t.transactionId || "",
          gatewaySessionId: t.gatewaySessionId || "",
          amount: t.amount,
          currency: t.currency,
          status: t.status,
          verifiedAt: t.verifiedAt || null,
          createdAt: t.createdAt,
          appointmentId: String(t.appointmentId),
          appointmentDate: appointment?.date || "",
          appointmentTime: appointment ? formatTime12h(appointment.startTime) : "",
          doctorName: doctor?.name || "CareSync Specialist",
          doctorDepartment: doctor?.department || "",
          doctorLicenseNumber: doctor?.licenseNumber || "",
          clinicName: doctor?.clinicName || "",
          mode: appointment?.mode || "",
        };
      }),
    });
  })
);

// SSLCommerz backend-verified callbacks. Redirects are never trusted on their own.
async function handleSslCommerzSuccess(req, res, { redirect = true } = {}) {
  const validation = await validateSslCommerzPayload(req.body);
  if (!validation.ok) {
    if (redirect) return res.redirect(`${getClientUrl()}/payment/fail?reason=${encodeURIComponent(validation.message)}`);
    return sendError(res, validation.status, validation.message);
  }

  const { result, transaction } = validation;
  const outcome = await confirmPaidAppointment({
    appointmentId: transaction.appointmentId,
    patientId: transaction.patientId,
    gateway: "sslcommerz",
    bookingReference: transaction.bookingReference,
    transactionId: result.bank_trans_id || result.tran_id,
    gatewaySessionId: result.val_id,
    amount: Number(result.amount || result.total_amount),
    currency: String(result.currency || transaction.currency).toLowerCase(),
    gatewayResponse: {
      val_id: result.val_id,
      tran_id: result.tran_id,
      bank_trans_id: result.bank_trans_id,
      card_type: result.card_type,
      status: result.status,
    },
  });

  if (redirect) {
    return res.redirect(
      `${getClientUrl()}/payment/success?ref=${encodeURIComponent(transaction.bookingReference)}&verified=${outcome.confirmed ? "1" : "0"}`
    );
  }
  return res.json({ received: true, verified: outcome.confirmed, reason: outcome.reason });
}

async function handleSslCommerzFailure(req, res, status, { redirect = true } = {}) {
  const bookingReference = req.body?.tran_id || req.query?.tran_id;
  if (bookingReference) {
    const transaction = await Transaction.findOne({ gateway: "sslcommerz", bookingReference });
    if (transaction && transaction.status !== "paid") {
      transaction.status = status;
      transaction.gatewayResponse = {
        val_id: req.body?.val_id || "",
        failedreason: req.body?.failedreason || "",
      };
      await transaction.save();
    }
  }
  if (redirect) {
    const reason = req.body?.failedreason || "Payment was not completed.";
    return res.redirect(`${getClientUrl()}/payment/fail?reason=${encodeURIComponent(reason)}`);
  }
  return res.json({ received: true });
}

callbackRouter.all("/sslcommerz/success", asyncHandler((req, res) => handleSslCommerzSuccess(req, res)));
callbackRouter.all("/sslcommerz/ipn", asyncHandler((req, res) => handleSslCommerzSuccess(req, res, { redirect: false })));
callbackRouter.all("/sslcommerz/fail", asyncHandler((req, res) => handleSslCommerzFailure(req, res, "failed")));
callbackRouter.all("/sslcommerz/cancel", asyncHandler((req, res) => handleSslCommerzFailure(req, res, "cancelled")));

async function refundStripePayment(appointment) {
  // Idempotency guard: do not issue duplicate refunds.
  if (appointment.paymentStatus === "refunded") {
    const existingRefund = await Transaction.findOne({
      appointmentId: appointment._id,
      gateway: "stripe",
      status: "refunded",
    }).sort({ createdAt: -1 });
    if (existingRefund) return existingRefund;
  }

  const transaction = await Transaction.findOne({
    appointmentId: appointment._id,
    gateway: "stripe",
    status: "paid",
  }).sort({ createdAt: -1 });
  if (!transaction) {
    // If a refund was already recorded, treat as idempotent success.
    const refunded = await Transaction.findOne({
      appointmentId: appointment._id,
      gateway: "stripe",
      status: "refunded",
    }).sort({ createdAt: -1 });
    if (refunded) {
      if (appointment.paymentStatus !== "refunded") {
        appointment.paymentStatus = "refunded";
        await appointment.save();
      }
      return refunded;
    }
    throw Object.assign(new Error("No paid Stripe transaction found for this appointment."), { status: 404 });
  }

  const stripe = getStripe();
  const session = transaction.gatewaySessionId
    ? await stripe.checkout.sessions.retrieve(transaction.gatewaySessionId)
    : null;
  const paymentIntent = session?.payment_intent || transaction.transactionId;
  const refundParams =
    typeof paymentIntent === "string" && paymentIntent.startsWith("pi_")
      ? { payment_intent: paymentIntent }
      : { charge: paymentIntent };

  let refund;
  try {
    refund = await stripe.refunds.create(refundParams, {
      idempotencyKey: `refund-${String(appointment._id)}-${String(transaction._id)}`,
    });
  } catch (error) {
    // If Stripe reports the charge is already refunded, reconcile local state.
    const message = String(error?.message || "").toLowerCase();
    if (message.includes("already been refunded") || message.includes("charge has already been refunded")) {
      refund = { id: error?.raw?.charge || transaction.transactionId, status: "succeeded", alreadyRefunded: true };
    } else {
      throw Object.assign(
        new Error(error?.message || "Stripe refund request failed."),
        { status: error?.statusCode || 502 }
      );
    }
  }

  const refundStatus = String(refund?.status || "").toLowerCase();
  if (!["succeeded", "pending"].includes(refundStatus)) {
    throw Object.assign(
      new Error(`Stripe refund was not confirmed (status: ${refundStatus || "unknown"}).`),
      { status: 502 }
    );
  }

  // Only mark refunded when Stripe confirms the refund object status.
  if (refundStatus !== "succeeded") {
    // Pending refunds are not marked as completed refunded state.
    throw Object.assign(
      new Error("Stripe refund is pending confirmation. Please retry or check Stripe dashboard before cancelling."),
      { status: 409 }
    );
  }

  transaction.status = "refunded";
  transaction.gatewayResponse = {
    ...(transaction.gatewayResponse && typeof transaction.gatewayResponse === "object" ? transaction.gatewayResponse : {}),
    refundId: refund.id || "",
    refundStatus,
    refundedAt: new Date().toISOString(),
  };
  await transaction.save();

  appointment.paymentStatus = "refunded";
  await appointment.save();
  return transaction;
}

// Stripe webhook (mounted with express.raw before express.json).
async function handleWebhook(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return sendError(res, 503, "Stripe webhook secret is not configured.");

  const stripe = getStripe();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], secret);
  } catch (error) {
    return sendError(res, 400, `Invalid Stripe signature: ${error.message}`);
  }

  const session = event.data?.object;

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    if (session?.payment_status !== "paid" || !session.metadata?.appointmentId) {
      return res.json({ received: true });
    }
    const appointment = await Appointment.findById(session.metadata.appointmentId);
    if (!appointment) {
      console.warn("[stripe] appointment not found", session.metadata.appointmentId);
      return res.json({ received: true });
    }
    if (session.metadata.patientId && session.metadata.patientId !== appointment.patientId) {
      console.warn("[stripe] patient mismatch", session.id);
      return res.json({ received: true });
    }
    const amount = session.amount_total != null ? session.amount_total / 100 : appointment.fee;
    if (Math.abs(amount - appointment.fee) > 0.01) {
      console.warn("[stripe] amount mismatch", session.id);
      return res.json({ received: true });
    }

    if (appointment.status === "cancelled" && appointment.paymentStatus !== "paid") {
      // Appointment was cancelled while checkout was in flight. Refund the captured payment.
      try {
        const stripe = getStripe();
        const refund = await stripe.refunds.create(
          typeof session.payment_intent === "string" && session.payment_intent.startsWith("pi_")
            ? { payment_intent: session.payment_intent }
            : { charge: session.payment_intent },
          { idempotencyKey: `refund-cancelled-checkout-${String(appointment._id)}` }
        );
        if (refund?.status !== "succeeded") {
          throw new Error(`Stripe refund was not confirmed (status: ${refund?.status || "unknown"}).`);
        }
        await upsertPaidTransaction({
          appointment,
          gateway: "stripe",
          bookingReference: session.metadata.bookingReference || buildBookingReference(appointment._id),
          transactionId: session.payment_intent || session.id,
          gatewaySessionId: session.id,
          amount,
          currency: session.currency || appointment.currency || CURRENCY,
          gatewayResponse: { sessionId: session.id, reason: "Appointment cancelled during checkout", refundId: refund.id },
        });
        await Transaction.updateOne(
          { gateway: "stripe", bookingReference: session.metadata.bookingReference || buildBookingReference(appointment._id) },
          { $set: { status: "refunded" } }
        );
        appointment.paymentStatus = "refunded";
        await appointment.save();
      } catch (refundError) {
        // Do not mark as refunded/paid. Keep a clear failure record for manual reconciliation.
        console.error("[stripe] refund failed for cancelled checkout", refundError);
        await markTransactionUnsuccessful({
          appointment,
          gateway: "stripe",
          bookingReference: session.metadata.bookingReference || buildBookingReference(appointment._id),
          status: "failed",
          gatewayResponse: {
            sessionId: session.id,
            reason: "Appointment cancelled during checkout; automatic refund failed",
            error: refundError?.message || String(refundError),
          },
        });
      }
      return res.json({ received: true });
    }

    await confirmPaidAppointment({
      appointmentId: appointment._id,
      patientId: appointment.patientId,
      gateway: "stripe",
      bookingReference: session.metadata.bookingReference || buildBookingReference(appointment._id),
      transactionId: session.payment_intent || session.id,
      gatewaySessionId: session.id,
      amount,
      currency: session.currency || appointment.currency || CURRENCY,
      gatewayResponse: { sessionId: session.id, paymentStatus: session.payment_status },
    });
    return res.json({ received: true });
  }

  if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    const appointment = session?.metadata?.appointmentId
      ? await Appointment.findById(session.metadata.appointmentId)
      : null;
    if (appointment && appointment.paymentStatus !== "paid") {
      await markTransactionUnsuccessful({
        appointment,
        gateway: "stripe",
        bookingReference: session.metadata.bookingReference || buildBookingReference(appointment._id),
        status: "failed",
        gatewayResponse: { sessionId: session.id, eventType: event.type },
      });
    }
    return res.json({ received: true });
  }

  if (event.type === "charge.refunded") {
    const paymentIntent = session?.payment_intent;
    if (paymentIntent) {
      const transaction = await Transaction.findOne({
        gateway: "stripe",
        transactionId: paymentIntent,
        status: "paid",
      });
      if (transaction) {
        transaction.status = "refunded";
        await transaction.save();
        const appointment = await Appointment.findById(transaction.appointmentId);
        if (appointment) {
          appointment.paymentStatus = "refunded";
          if (appointment.status !== "completed") appointment.status = "cancelled";
          await appointment.save();
          const { releaseSlot } = require("./appointments");
          await releaseSlot(appointment);
        }
      }
    }
    return res.json({ received: true });
  }

  return res.json({ received: true });
}

module.exports = {
  router,
  callbackRouter,
  handleWebhook,
  confirmPaidAppointment,
  markTransactionUnsuccessful,
  refundStripePayment,
  buildBookingReference,
};
