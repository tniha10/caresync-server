// Seeds clearly identified SAMPLE doctor profiles for local development.
// These are demonstration records, not real verified practitioners.
require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");
const { connectToDatabase } = require("../src/config/db");
const Doctor = require("../src/models/Doctor");

const SAMPLE_DOCTORS = [
  {
    name: "Dr. Ayesha Rahman (Sample)",
    department: "Cardiology",
    specialty: "Preventive Cardiology & Hypertension",
    licenseNumber: "SAMPLE-BMDC-1001",
    clinicName: "Sample Heart Care Center",
    clinicAffiliation: "Sample Heart Care Center",
    location: "Dhaka",
    consultationFee: 45,
    experienceYears: 12,
    bio: "Sample demonstration profile for local development. Focus areas include preventive heart care and blood pressure management.",
    image: "https://images.unsplash.com/photo-1559839734-2b71ea197ec2?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.9,
    ratingCount: 24,
  },
  {
    name: "Dr. Imran Hossain (Sample)",
    department: "Neurology",
    specialty: "Headache & Neuromuscular Disorders",
    licenseNumber: "SAMPLE-BMDC-1002",
    clinicName: "Sample Neuro Clinic",
    clinicAffiliation: "Sample Neuro Clinic",
    location: "Dhaka",
    consultationFee: 55,
    experienceYears: 10,
    bio: "Sample demonstration profile for local development. Interested in migraine, dizziness and nerve-related conditions.",
    image: "https://images.unsplash.com/photo-1612349317150-e413f6a5b16d?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.8,
    ratingCount: 18,
  },
  {
    name: "Dr. Farhana Kabir (Sample)",
    department: "Pediatrics",
    specialty: "Child Health & Vaccination",
    licenseNumber: "SAMPLE-BMDC-1003",
    clinicName: "Sample Children's Clinic",
    clinicAffiliation: "Sample Children's Clinic",
    location: "Chattogram",
    consultationFee: 35,
    experienceYears: 9,
    bio: "Sample demonstration profile for local development. Covers routine child check-ups and common childhood illnesses.",
    image: "https://images.unsplash.com/photo-1594824476967-48c8b964273f?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.9,
    ratingCount: 31,
  },
  {
    name: "Dr. Tanvir Ahmed (Sample)",
    department: "Dermatology",
    specialty: "Skin, Hair & Allergic Conditions",
    licenseNumber: "SAMPLE-BMDC-1004",
    clinicName: "Sample Skin & Laser Center",
    clinicAffiliation: "Sample Skin & Laser Center",
    location: "Sylhet",
    consultationFee: 40,
    experienceYears: 8,
    bio: "Sample demonstration profile for local development. Covers acne, eczema, rashes and hair concerns.",
    image: "https://images.unsplash.com/photo-1622253692010-333f2da6031d?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.7,
    ratingCount: 15,
  },
  {
    name: "Dr. Nusrat Jahan (Sample)",
    department: "Orthopedics",
    specialty: "Joint & Sports Injuries",
    licenseNumber: "SAMPLE-BMDC-1005",
    clinicName: "Sample Orthopedic Center",
    clinicAffiliation: "Sample Orthopedic Center",
    location: "Dhaka",
    consultationFee: 50,
    experienceYears: 14,
    bio: "Sample demonstration profile for local development. Covers joint pain, sprains and rehabilitation guidance.",
    image: "https://images.unsplash.com/photo-1537368910025-700350fe46c7?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.8,
    ratingCount: 22,
  },
  {
    name: "Dr. Kamrul Islam (Sample)",
    department: "General Medicine",
    specialty: "Family Medicine & Preventive Care",
    licenseNumber: "SAMPLE-BMDC-1006",
    clinicName: "Sample Family Practice",
    clinicAffiliation: "Sample Family Practice",
    location: "Rajshahi",
    consultationFee: 25,
    experienceYears: 11,
    bio: "Sample demonstration profile for local development. First point of contact for general health concerns.",
    image: "https://images.unsplash.com/photo-1582750433449-648ed127bb54?auto=format&fit=crop&w=600&q=80",
    ratingAverage: 4.6,
    ratingCount: 40,
  },
];

async function main() {
  await connectToDatabase();
  let inserted = 0;
  for (const item of SAMPLE_DOCTORS) {
    const result = await Doctor.updateOne(
      { licenseNumber: item.licenseNumber },
      {
        $setOnInsert: {
          ...item,
          userId: `sample-${item.licenseNumber.toLowerCase()}`,
          email: "",
          phone: "",
          licenseDocumentUrl: "https://example.invalid/sample-license.pdf",
          certificateUrls: [],
          verificationStatus: "approved",
          verifiedAt: new Date(),
          isSuspended: false,
          isSample: true,
        },
      },
      { upsert: true }
    );
    if (result.upsertedCount) inserted += 1;
  }
  console.log(`Sample doctor seed complete: ${inserted} inserted, ${SAMPLE_DOCTORS.length - inserted} already present.`);
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
