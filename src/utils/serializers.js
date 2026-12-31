function publicUser(user) {
  if (!user) return null;
  return {
    id: String(user._id || user.id),
    name: user.name || "",
    email: user.email || "",
    image: user.image || "",
    phone: user.phone || "",
    bio: user.bio || "",
    role: user.role || "user",
    isBlocked: Boolean(user.isBlocked),
    createdAt: user.createdAt || null,
  };
}

function publicDoctor(doctor, user = null, { includeSensitive = false } = {}) {
  if (!doctor) return null;
  const base = {
    id: String(doctor._id || doctor.id),
    userId: doctor.userId,
    name: doctor.name || user?.name || "",
    email: doctor.email || user?.email || "",
    image: doctor.image || user?.image || "",
    department: doctor.department,
    specialty: doctor.specialty,
    clinicName: doctor.clinicName || "",
    clinicAffiliation: doctor.clinicAffiliation || "",
    location: doctor.location,
    consultationFee: doctor.consultationFee,
    experienceYears: doctor.experienceYears || 0,
    bio: doctor.bio || "",
    ratingAverage: Number(doctor.ratingAverage || 0),
    ratingCount: Number(doctor.ratingCount || 0),
    verificationStatus: doctor.verificationStatus,
    verifiedAt: doctor.verifiedAt || null,
    isSuspended: Boolean(doctor.isSuspended),
    isSample: Boolean(doctor.isSample),
    createdAt: doctor.createdAt || null,
  };

  if (includeSensitive) {
    return {
      ...base,
      licenseNumber: doctor.licenseNumber || "",
      licenseDocumentUrl: doctor.licenseDocumentUrl || "",
      certificateUrls: doctor.certificateUrls || [],
      verificationNote: doctor.verificationNote || "",
      phone: doctor.phone || "",
      updatedAt: doctor.updatedAt || null,
    };
  }

  return base;
}

module.exports = { publicUser, publicDoctor };
