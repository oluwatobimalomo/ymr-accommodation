import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { emailOutbox, passwordResetTokens, roles, sessions, userRoles, users } from "@/db/schema";
import { hashPassword, MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { recordAudit } from "@/lib/audit";

const RESET_TTL_MS = 30 * 60_000;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function escapeHtml(value: string) {
  return value.replace(/[&<>\"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

export async function requestStaffPasswordReset(email: string, resetUrlBase: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return;
  const db = getDb();
  const [user] = await db.select({ id: users.id, name: users.name, email: users.email, status: users.status })
    .from(users).where(sql`lower(${users.email}) = ${normalizedEmail}`).limit(1);

  // Keep the public response identical for unknown, pending, disabled, and active accounts.
  if (!user || user.status !== "ACTIVE") return;
  const [staffRole] = await db.select({ userId: userRoles.userId }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id)).limit(1);
  if (!staffRole) return;

  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + RESET_TTL_MS);
  const resetUrl = new URL(`/staff/reset-password?token=${encodeURIComponent(token)}`, resetUrlBase).toString();
  const safeName = escapeHtml(user.name);
  const safeUrl = escapeHtml(resetUrl);
  const textBody = `Hello ${user.name},\n\nUse this link to reset your YMR Accommodation staff password. It expires in 30 minutes and can only be used once:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email. Your password will not change.`;
  const htmlBody = `<div style="font-family:Arial,sans-serif;color:#203b35;max-width:600px;margin:0 auto;padding:32px"><p style="color:#b65308;font-weight:bold;letter-spacing:2px">YMR ACCOMMODATION</p><h1>Reset your staff password</h1><p>Hello ${safeName},</p><p>Use the button below to choose a new password. This link expires in 30 minutes and can only be used once.</p><p style="margin:32px 0"><a href="${safeUrl}" style="background:#b65308;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Reset password</a></p><p>If you did not request this, you can ignore this email. Your password will not change.</p></div>`;

  await db.transaction(async (tx) => {
    const [lockedUser] = await tx.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, user.id)).for("update").limit(1);
    if (!lockedUser || lockedUser.status !== "ACTIVE") return;
    await tx.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));
    await tx.insert(passwordResetTokens).values({ userId: user.id, tokenHash, expiresAt });
    await tx.insert(emailOutbox).values({
      dedupeKey: `staff-password-reset:${tokenHash}`,
      recipientEmail: user.email,
      subject: "Reset your YMR Accommodation staff password",
      textBody,
      htmlBody,
    });
  });
}

export async function resetStaffPassword(token: string, password: string) {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) throw new Error("Use a password between 12 and 200 characters.");
  const tokenHash = hashToken(token);
  const passwordHash = await hashPassword(password);
  const db = getDb();
  const now = new Date();

  await db.transaction(async (tx) => {
    const [candidate] = await tx.select({ id: passwordResetTokens.id, userId: passwordResetTokens.userId })
      .from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.tokenHash, tokenHash), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, now)))
      .limit(1);
    if (!candidate) throw new Error("This password reset link is invalid or has expired. Request a new one.");

    const [account] = await tx.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, candidate.userId)).for("update").limit(1);
    if (!account || account.status !== "ACTIVE") throw new Error("This password reset link is invalid or has expired. Request a new one.");

    const [consumed] = await tx.update(passwordResetTokens).set({ usedAt: now })
      .where(and(eq(passwordResetTokens.id, candidate.id), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, now)))
      .returning({ id: passwordResetTokens.id });
    if (!consumed) throw new Error("This password reset link is invalid or has expired. Request a new one.");

    await tx.update(users).set({ passwordHash, failedLoginCount: 0, lockedUntil: null, updatedAt: now }).where(eq(users.id, account.id));
    await tx.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, account.id), sql`${passwordResetTokens.id} <> ${candidate.id}`));
    await tx.delete(sessions).where(eq(sessions.userId, account.id));
    await recordAudit(tx, { actor: null, action: "staff.password_reset", entityType: "user", entityId: account.id });
  });
}
