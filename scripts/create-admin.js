// Secure first-admin bootstrap:
//   node scripts/create-admin.js <email> <strong-password> <ADMIN_SETUP_KEY> [name]
// Requires the client (Better Auth) to be running at AUTH_BASE_URL so the
// account is created with Better Auth's own password hashing.
require("dotenv").config({ quiet: true });

const { MongoClient } = require("mongodb");

async function main() {
  const [email, password, setupKey, name] = process.argv.slice(2);

  if (!email || !password || !setupKey) {
    console.error("Usage: npm run create-admin -- <email> <strong-password> <ADMIN_SETUP_KEY> [name]");
    process.exit(1);
  }
  if (!process.env.ADMIN_SETUP_KEY || setupKey !== process.env.ADMIN_SETUP_KEY) {
    console.error("Invalid ADMIN_SETUP_KEY.");
    process.exit(1);
  }
  if (!process.env.MONGODB_URI) {
    console.error("MONGODB_URI is required.");
    process.exit(1);
  }
  if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password)) {
    console.error("Password must be at least 8 characters with uppercase and lowercase letters.");
    process.exit(1);
  }

  const authUrl = (process.env.AUTH_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
  const client = new MongoClient(process.env.MONGODB_URI);

  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DB_NAME || undefined);
    const users = db.collection("users");
    const existing = await users.findOne({ email: email.toLowerCase().trim() });

    if (existing) {
      await users.updateOne(
        { _id: existing._id },
        { $set: { role: "admin", isBlocked: false } }
      );
      console.log(`Granted admin role to existing account: ${email}`);
      return;
    }

    const response = await fetch(`${authUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name || "CareSync Administrator",
        email: email.toLowerCase().trim(),
        password,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.user?.id) {
      throw new Error(result.message || `Better Auth sign-up failed (${response.status}).`);
    }

    const updated = await users.updateOne(
      { _id: result.user.id },
      { $set: { role: "admin", isBlocked: false } }
    );
    if (updated.matchedCount !== 1) {
      throw new Error("Created user record could not be updated to admin.");
    }

    console.log(`Admin created: ${email}`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
