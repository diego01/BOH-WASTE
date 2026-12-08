"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { IconChevronLeft, IconClose } from "@/components/icons";
import { PinPad } from "@/components/PinPad";
import { clearCachedPages } from "@/components/ServiceWorker";
import { useT } from "@/components/I18nProvider";
import { ErrorText, fieldClass } from "@/components/ui";
import { login } from "./actions";

/** Accounts recently used on this device, so a shared phone needs a tap instead of typing. */
type Recent = { email: string; name: string };
const RECENT_KEY = "boh_recent_accounts";
const MAX_RECENT = 8;
const PIN_MIN = 4;
const PIN_MAX = 8;

const RECENT_EVENT = "boh-recent-accounts";

function rawRecent(): string {
  try {
    return localStorage.getItem(RECENT_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}

function parseRecent(raw: string): Recent[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((r) => typeof r?.email === "string") : [];
  } catch {
    return [];
  }
}

function writeRecent(list: Recent[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
    window.dispatchEvent(new Event(RECENT_EVENT));
  } catch {
    /* private mode: the list just isn't remembered */
  }
}

function subscribeRecent(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(RECENT_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(RECENT_EVENT, cb);
  };
}

export function LoginForm() {
  const router = useRouter();
  const { t } = useT();
  const recentRaw = useSyncExternalStore(subscribeRecent, rawRecent, () => "[]");
  const recent = useMemo(() => parseRecent(recentRaw), [recentRaw]);
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<"email" | "pin">("email");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  // Whoever was signed in before is gone: drop their cached offline screens.
  useEffect(() => clearCachedPages(), []);

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  function goToPin(e?: string) {
    if (e !== undefined) setEmail(e);
    setPin("");
    setError(undefined);
    setStep("pin");
  }

  function forget(e: string) {
    writeRecent(recent.filter((r) => r.email !== e));
  }

  function submit() {
    if (pin.length < PIN_MIN) return;
    setError(undefined);
    start(async () => {
      const res = await login(email.trim(), pin);
      if (!res.ok) {
        setError(res.error);
        setPin("");
        return;
      }
      writeRecent([{ email: res.email, name: res.name }, ...parseRecent(rawRecent()).filter((r) => r.email !== res.email)]);
      router.replace(res.next);
    });
  }

  if (step === "email") {
    return (
      <section className="mt-6">
        {recent.length > 0 && (
          <>
            <p className="mb-3 text-center text-muted">{t("Who's logging?", "¿Quién registra?")}</p>
            <ul className="grid grid-cols-2 gap-3">
              {recent.map((r) => (
                <li key={r.email} className="relative">
                  <button
                    onClick={() => goToPin(r.email)}
                    className="flex min-h-20 w-full flex-col items-start justify-center rounded-2xl bg-white px-4 py-3 pr-9 text-left shadow-sm active:bg-brand-soft"
                  >
                    <span className="text-lg font-semibold capitalize leading-tight">{r.name}</span>
                    <span className="max-w-full truncate text-xs text-muted">{r.email}</span>
                  </button>
                  <button
                    onClick={() => forget(r.email)}
                    aria-label={t(`Remove ${r.name} from this device`, `Quitar a ${r.name} de este equipo`)}
                    className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-full text-muted active:bg-gray-100"
                  >
                    <IconClose width={14} height={14} />
                  </button>
                </li>
              ))}
            </ul>
            <p className="mb-2 mt-6 text-center text-sm text-muted">{t("Someone else?", "¿Otra persona?")}</p>
          </>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (validEmail) goToPin();
          }}
        >
          <label className="mb-1.5 block text-[15px] font-medium text-muted" htmlFor="email">
            {t("Email", "Correo")}
          </label>
          <input
            id="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t("name@example.com", "nombre@ejemplo.com")}
            className={fieldClass}
          />
          <button
            type="submit"
            disabled={!validEmail}
            className="mt-3 h-14 w-full rounded-2xl bg-brand-dark text-lg font-semibold text-white disabled:bg-brand-soft"
          >
            {t("Continue", "Continuar")}
          </button>
        </form>
        <p className="mt-4 text-center text-sm text-muted">
          {t("Forgot your PIN? Ask an Admin to reset it.", "¿Olvidaste tu PIN? Pídele a un Admin que lo restablezca.")}
        </p>
      </section>
    );
  }

  return (
    <section className="mt-4">
      <button onClick={() => setStep("email")} className="-ml-2 flex h-11 items-center gap-1 px-2 font-medium text-brand-dark">
        <IconChevronLeft /> {t("Change account", "Cambiar cuenta")}
      </button>
      <p className="mb-6 mt-2 text-center text-xl">
        <span className="block truncate text-[15px] text-muted">{email}</span>
        {t("Enter your PIN", "Ingresa tu PIN")}
      </p>
      <PinPad value={pin} onChange={(v) => setPin(v.slice(0, PIN_MAX))} maxLength={PIN_MAX} disabled={pending} />
      <div className="mx-auto mt-4 max-w-xs">
        <button
          onClick={submit}
          disabled={pending || pin.length < PIN_MIN}
          className="h-14 w-full rounded-2xl bg-brand-dark text-lg font-semibold text-white disabled:bg-brand-soft"
        >
          {pending ? t("Checking…", "Verificando…") : t("Enter", "Entrar")}
        </button>
        <ErrorText>{error}</ErrorText>
      </div>
    </section>
  );
}
