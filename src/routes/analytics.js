const express = require("express");
const mongoose = require("mongoose");
const Appointment = require("../models/Appointment");
const Transaction = require("../models/Transaction");
const User = require("../models/User");
const Doctor = require("../models/Doctor");
const { verifyToken, requireRole, requireDoctorProfile } = require("../middleware/auth");
const { asyncHandler } = require("../utils/http");

const operatorRouter = express.Router();
const adminRouter = express.Router();

// Challenge 1: MongoDB aggregation pipeline ($match, $group, $project) scoped
// strictly to the authenticated operator's doctor profile.
operatorRouter.get(
  "/",
  verifyToken,
  requireRole("operator"),
  requireDoctorProfile,
  asyncHandler(async (req, res) => {
    const doctorId = new mongoose.Types.ObjectId(String(req.doctor._id));
    const [result] = await Appointment.aggregate([
      { $match: { doctorId } },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalAppointments: { $sum: 1 },
                completedAppointments: {
                  $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
                },
                activeAppointments: {
                  $sum: {
                    $cond: [{ $in: ["$status", ["pending", "confirmed", "in-progress"]] }, 1, 0],
                  },
                },
                totalRevenue: {
                  $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$fee", 0] },
                },
                averageRating: { $avg: "$rating" },
              },
            },
            {
              $project: {
                _id: 0,
                totalAppointments: 1,
                completedAppointments: 1,
                activeAppointments: 1,
                totalRevenue: { $round: ["$totalRevenue", 2] },
                averageRating: { $round: ["$averageRating", 2] },
              },
            },
          ],
          monthlyVolume: [
            { $match: { status: { $ne: "cancelled" } } },
            {
              $group: {
                _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                appointments: { $sum: 1 },
                revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$fee", 0] } },
              },
            },
            {
              $project: {
                _id: 0,
                month: "$_id",
                appointments: 1,
                revenue: { $round: ["$revenue", 2] },
              },
            },
            { $sort: { month: 1 } },
          ],
          doctorRatings: [
            { $match: { rating: { $ne: null } } },
            {
              $group: {
                _id: "$doctorId",
                averageRating: { $avg: "$rating" },
                ratingCount: { $sum: 1 },
              },
            },
            {
              $lookup: {
                from: "doctors",
                localField: "_id",
                foreignField: "_id",
                as: "doctor",
              },
            },
            {
              $project: {
                _id: 0,
                doctorId: "$_id",
                doctorName: { $arrayElemAt: ["$doctor.name", 0] },
                averageRating: { $round: ["$averageRating", 2] },
                ratingCount: 1,
              },
            },
          ],
          recentFeedback: [
            { $match: { rating: { $ne: null } } },
            { $sort: { updatedAt: -1 } },
            { $limit: 5 },
            { $project: { _id: 0, rating: 1, feedback: 1, date: 1, updatedAt: 1 } },
          ],
        },
      },
    ]);

    const summary = result.summary[0] || {
      totalAppointments: 0,
      completedAppointments: 0,
      activeAppointments: 0,
      totalRevenue: 0,
      averageRating: 0,
    };

    return res.json({
      doctorId: String(req.doctor._id),
      doctorName: req.doctor.name,
      ...summary,
      monthlyVolume: result.monthlyVolume,
      doctorRatings: result.doctorRatings,
      recentFeedback: result.recentFeedback,
    });
  })
);

adminRouter.use(verifyToken, requireRole("admin"));

adminRouter.get("/", asyncHandler(async (_, res) => {
  const [appointmentStats] = await Appointment.aggregate([
    {
      $group: {
        _id: null,
        totalAppointments: { $sum: 1 },
        activeAppointments: {
          $sum: { $cond: [{ $in: ["$status", ["pending", "confirmed", "in-progress"]] }, 1, 0] },
        },
        completedAppointments: {
          $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
        },
        totalRevenue: {
          $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$fee", 0] },
        },
      },
    },
    {
      $project: {
        _id: 0,
        totalAppointments: 1,
        activeAppointments: 1,
        completedAppointments: 1,
        totalRevenue: { $round: ["$totalRevenue", 2] },
      },
    },
  ]);

  const [revenueStats] = await Transaction.aggregate([
    { $match: { status: "paid" } },
    {
      $group: {
        _id: null,
        totalPaid: { $sum: "$amount" },
        transactionCount: { $sum: 1 },
      },
    },
    { $project: { _id: 0, totalPaid: { $round: ["$totalPaid", 2] }, transactionCount: 1 } },
  ]);

  const [usersByRole, pendingDoctors, topSpecialties] = await Promise.all([
    User.aggregate([
      { $match: { role: { $in: ["user", "operator", "admin"] } } },
      { $group: { _id: "$role", count: { $sum: 1 } } },
      { $project: { _id: 0, role: "$_id", count: 1 } },
    ]),
    Doctor.countDocuments({ verificationStatus: "pending" }),
    Doctor.aggregate([
      { $match: { verificationStatus: "approved", isSuspended: false } },
      {
        $group: {
          _id: "$department",
          doctors: { $sum: 1 },
          averageFee: { $avg: "$consultationFee" },
        },
      },
      {
        $project: {
          _id: 0,
          specialty: "$_id",
          doctors: 1,
          averageFee: { $round: ["$averageFee", 2] },
        },
      },
      { $sort: { doctors: -1 } },
      { $limit: 6 },
    ]),
  ]);

  const roleMap = new Map(usersByRole.map((item) => [item.role, item.count]));

  return res.json({
    totalRevenue: revenueStats?.totalPaid || appointmentStats?.totalRevenue || 0,
    totalUsers: usersByRole.reduce((sum, item) => sum + item.count, 0),
    patients: roleMap.get("user") || 0,
    operators: roleMap.get("operator") || 0,
    pendingDoctorApplications: pendingDoctors,
    totalAppointments: appointmentStats?.totalAppointments || 0,
    activeAppointments: appointmentStats?.activeAppointments || 0,
    completedAppointments: appointmentStats?.completedAppointments || 0,
    successfulTransactions: revenueStats?.transactionCount || 0,
    topSpecialties,
  });
}));

module.exports = { operatorRouter, adminRouter };
