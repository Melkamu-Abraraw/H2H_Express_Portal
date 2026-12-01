// Adds an owner and emails them a one-time link to set their own password, the same invitation
// the Staff page sends. Nobody else ever sees or types their password.
//   npm run invite-owner -- --email owner@example.com --name "Full Name"
//   npm run invite-owner -- --email owner@example.com --resend   (new link; the old one stops working)
// Links point at --site, else PUBLIC_SITE_URL, else the live portal. If the email can't be sent,
// the link is printed so you can pass it on yourself.
import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { MongoClient } from "mongodb";
import { emailConfigured, sendStaffInvite } from "../src/lib/server/email.js";

// Same as INVITE_DAYS in src/lib/server/staff.js.
const INVITE_DAYS = 7;
const DEFAULT_SITE = "https://portal.handtohandexpress.com";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    site: { type: "string" },
    resend: { type: "boolean", default: false },
  },
});

function fail(message) {
  console.error(message);
  process.exit(1);
}

const email = values.email?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("Pass a valid --email.");
const name = values.name?.trim().replace(/\s+/g, " ").slice(0, 80);
if (!values.resend && !name) fail('Pass --name "Full Name" for a new owner.');
const site = (values.site || process.env.PUBLIC_SITE_URL || DEFAULT_SITE).replace(/\/$/, "");
if (!/^https?:\/\/[^/]+$/.test(site)) fail("--site must look like https://portal.example.com");
if (!process.env.MONGODB_URI) fail("MONGODB_URI is not set. Run it through npm run invite-owner.");

const client = await new MongoClient(process.env.MONGODB_URI).connect();
try {
  const users = client.db(process.env.MONGODB_DB || "h2h-express").collection("users");
  const now = new Date();
  let user = await users.findOne({ email });

  if (values.resend) {
    if (!user) fail(`No user with email ${email}. Leave out --resend to add them.`);
    if (user.passwordHash) fail(`${email} has already set a password. They can sign in, or reset it with create-user.mjs --reset.`);
    if (user.role !== "owner") fail(`${email} is a ${user.role}, not an owner. Change their role on the Staff page.`);
  } else {
    if (user) {
      fail(
        user.passwordHash
          ? `${email} already has an account.`
          : `${email} was already invited. Add --resend to send a new link.`,
      );
    }
    // The same fields the Staff page saves; no branch means all branches.
    user = { email, name, phone: "", role: "owner", branch: null, createdAt: now, updatedAt: now };
    user._id = (await users.insertOne(user)).insertedId;
  }

  // Only the token's hash is stored; the link itself exists only in the email (and here).
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000);
  await users.updateOne(
    { _id: user._id },
    { $set: { invite: { tokenHash: createHash("sha256").update(token).digest("hex"), sentAt: now, expiresAt, sentBy: null }, updatedAt: now } },
  );
  const link = `${site}/activate?token=${encodeURIComponent(token)}`;
  console.log(`${values.resend ? "New invitation for" : "Added owner"} ${user.name} <${email}>. The link expires ${expiresAt.toLocaleString()}.`);

  if (!emailConfigured()) {
    console.log(`Email isn't set up (SMTP_*), so send them this one-time link yourself:\n${link}`);
  } else {
    try {
      await sendStaffInvite({
        to: email,
        name: user.name,
        role: "Owner",
        branch: "All branches",
        inviter: "Hand to Hand Express",
        link,
        expiresAt,
      });
      console.log(`Invitation emailed to ${email}.`);
    } catch (error) {
      console.error(`The email didn't go out (${error.message}). Send them this one-time link yourself:\n${link}`);
      process.exitCode = 1;
    }
  }
} finally {
  await client.close();
}
