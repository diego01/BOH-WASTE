"use server";

import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db, schema } from "@/db";
import { createSession, destroySession, getCurrentUser } from "@/lib/auth/session";
import { validatePin } from "@/lib/domain";
import { isLang, pickMsg } from "@/lib/i18n";
import { getT } from "@/lib/i18nServer";
import { setLangCookie } from "../language/actions";

const MAX_ATTEMPTS = 5;
// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("no-account-pin", 10);
const LOCK_MINUTES = 5;

export type LoginState = { error?: string } | undefined;
export type LoginResult = { ok: true; next: string; email: string; name: string } | { ok: false; error: string };

/**
 * Email + PIN. Errors never reveal whether the email exists. On success the
 * client remembers the account on this device and navigates to `next`.
 */
export async function login(emailRaw: string, pin: string): Promise<LoginResult> {
  const { t } = await getT();
  const wrong = { ok: false as const, error: t("Wrong email or PIN", "Correo o PIN incorrecto") };
  const parsed = z.object({ email: z.email(), pin: z.string().regex(/^\d{4,8}$/) }).safeParse({ email: emailRaw.trim().toLowerCase(), pin });
  if (!parsed.success) return wrong;

  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, parsed.data.email));
  if (!user || !user.active) {
    await bcrypt.compare(pin, DUMMY_HASH); // same timing whether or not the account exists
    return wrong;
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
    return {
      ok: false,
      error: t(`Too many attempts. Try again in ${mins} min or ask an Admin.`, `Demasiados intentos. Intenta en ${mins} min o pide ayuda a un Admin.`),
    };
  }

  const ok = await bcrypt.compare(pin, user.pinHash);
  if (!ok) {
    const attempts = user.failedAttempts + 1;
    const lock = attempts >= MAX_ATTEMPTS;
    await db
      .update(schema.users)
      .set({
        failedAttempts: lock ? 0 : attempts,
        lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : null,
      })
      .where(eq(schema.users.id, user.id));
    if (lock) return { ok: false, error: t(`Too many attempts. Locked for ${LOCK_MINUTES} min.`, `Demasiados intentos. Bloqueado por ${LOCK_MINUTES} min.`) };
    return wrong;
  }

  await db.update(schema.users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(schema.users.id, user.id));
  await createSession(user);
  // Each person's saved language follows them on a shared phone.
  if (isLang(user.language)) await setLangCookie(user.language);
  return { ok: true, next: user.mustChangePin ? "/change-pin" : "/log", email: parsed.data.email, name: user.name };
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

export async function changePin(newPin: string, confirm: string): Promise<LoginState> {
  const { t, lang } = await getT();
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (newPin !== confirm) return { error: t("PINs don't match", "Los PIN no coinciden") };
  const err = validatePin(newPin, user.role);
  if (err) return { error: pickMsg(err, lang) };

  const [row] = await db.select({ pinHash: schema.users.pinHash }).from(schema.users).where(eq(schema.users.id, user.id));
  if (row && (await bcrypt.compare(newPin, row.pinHash))) {
    return { error: t("Choose a PIN different from the current one", "Elige un PIN distinto al actual") };
  }

  await db
    .update(schema.users)
    .set({ pinHash: await bcrypt.hash(newPin, 10), mustChangePin: false, updatedAt: sql`now()` })
    .where(eq(schema.users.id, user.id));
  await db.insert(schema.auditLog).values({ userId: user.id, entity: "user", entityId: user.id, action: "pin.change" });
  await createSession({ ...user, mustChangePin: false });
  redirect("/log");
}
