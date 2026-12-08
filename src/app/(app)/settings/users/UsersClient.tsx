"use client";

import { useState, useTransition } from "react";
import type { Role } from "@/db/schema";
import { IconPlus } from "@/components/icons";
import { Badge, BottomSheet, Button, cx, ErrorText, Label, SelectField, TextField, Toggle } from "@/components/ui";
import { ROLES } from "@/lib/domain";
import { useT } from "@/components/I18nProvider";
import { saveUser } from "../actions";

type U = { id: string; name: string; email: string | null; role: Role; active: boolean; mustChangePin: boolean; locked: boolean };
type Draft = { id?: string; name: string; email: string; role: Role; active: boolean; locked?: boolean };
type Handover = { name: string; email: string; pin: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function UsersClient({ users, meId }: { users: U[]; meId: string }) {
  const { t, L } = useT();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const activeAdmins = users.filter((u) => u.role === "ADMIN" && u.active).length;

  return (
    <>
      <p className="text-[15px] leading-snug text-ink/80">
        {t(
          "Each person signs in with their email and a PIN. When you create a user or reset a PIN, the app shows a temporary PIN to hand over in person; they choose their own at first sign-in.",
          "Cada persona entra con su correo y un PIN. Al crear un usuario o restablecer un PIN, la app muestra un PIN temporal para entregarlo en persona; al entrar la primera vez, cada uno elige el suyo.",
        )}
      </p>
      <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl bg-white shadow-sm">
        {users.map((u) => (
          <li key={u.id}>
            <button
              onClick={() => setDraft({ id: u.id, name: u.name, email: u.email ?? "", role: u.role, active: u.active, locked: u.locked })}
              className="flex min-h-16 w-full items-center justify-between gap-2 px-4 py-2 text-left active:bg-gray-50"
            >
              <span className="min-w-0">
                <span className={cx("block text-[16px] font-medium capitalize", !u.active && "text-muted line-through")}>
                  {u.name}
                  {u.id === meId && <span className="ml-1 text-sm font-normal normal-case text-muted">({t("you", "tú")})</span>}
                </span>
                <span className="block truncate text-xs text-muted">{u.email ?? t("No email — can't sign in", "Sin correo — no puede entrar")}</span>
                <span className="mt-0.5 flex flex-wrap gap-1">
                  {u.mustChangePin && <Badge tone="warn">{t("Temp PIN", "PIN temporal")}</Badge>}
                  {u.locked && <Badge tone="waste">{t("Locked", "Bloqueado")}</Badge>}
                  {!u.active && <Badge>{t("Inactive", "Inactivo")}</Badge>}
                </span>
              </span>
              <Badge tone={u.role === "ADMIN" ? "brand" : "gray"}>{L.role[u.role]}</Badge>
            </button>
          </li>
        ))}
      </ul>
      <Button
        variant="secondary"
        className="mt-4 flex w-full items-center justify-center gap-2"
        onClick={() => setDraft({ name: "", email: "", role: "TEAM_MEMBER", active: true })}
      >
        <IconPlus /> {t("Add user", "Agregar usuario")}
      </Button>
      {draft && (
        <UserSheet
          key={draft.id ?? "new"}
          initial={draft}
          isLastAdmin={draft.role === "ADMIN" && activeAdmins <= 1 && !!users.find((u) => u.id === draft.id)?.active}
          onClose={() => setDraft(null)}
          onPin={(h) => {
            setDraft(null);
            setHandover(h);
          }}
        />
      )}
      {handover && <HandoverSheet handover={handover} onClose={() => setHandover(null)} />}
    </>
  );
}

function UserSheet({
  initial,
  isLastAdmin,
  onClose,
  onPin,
}: {
  initial: Draft;
  isLastAdmin: boolean;
  onClose: () => void;
  onPin: (h: Handover) => void;
}) {
  const { t, L } = useT();
  const [d, setD] = useState(initial);
  const [resetPin, setResetPin] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const isNew = !initial.id;
  const dirty = resetPin || JSON.stringify(d) !== JSON.stringify(initial);
  const valid = d.name.trim() && EMAIL_RE.test(d.email.trim());

  function save(unlock = false) {
    setError(undefined);
    start(async () => {
      const res = await saveUser({ id: d.id, name: d.name, email: d.email, role: d.role, active: d.active, resetPin, unlock });
      if (!res.ok) return setError(res.error);
      if (res.data.temporaryPin) onPin({ name: d.name.trim(), email: d.email.trim().toLowerCase(), pin: res.data.temporaryPin });
      else onClose();
    });
  }

  return (
    <BottomSheet
      open
      title={isNew ? t("New User", "Nuevo usuario") : t("Edit User", "Editar usuario")}
      onClose={onClose}
      footer={
        <div className="pb-3">
          <Button className="w-full" disabled={!dirty || !valid || pending} onClick={() => save()}>
            {isNew ? t("Create user", "Crear usuario") : t("Save", "Guardar")}
          </Button>
        </div>
      }
    >
      <Label>{t("Name", "Nombre")}</Label>
      <TextField value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} autoCapitalize="words" />

      <Label>{t("Email (used to sign in)", "Correo (con el que entra)")}</Label>
      <TextField
        type="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        value={d.email}
        onChange={(e) => setD({ ...d, email: e.target.value })}
        placeholder={t("name@example.com", "nombre@ejemplo.com")}
      />

      <Label strong>{t("Profile", "Perfil")}</Label>
      <SelectField value={d.role} onChange={(v) => setD({ ...d, role: v as Role })} options={ROLES.map((r) => ({ value: r, label: L.role[r] }))} />
      {isLastAdmin && d.role !== "ADMIN" && (
        <p className="mt-2 text-sm text-bad">{t("This is the last active Admin and can't be demoted.", "Es el último Admin activo y no se puede cambiar de perfil.")}</p>
      )}

      {isNew ? (
        <p className="mt-4 rounded-xl bg-brand-soft px-3 py-2 text-sm text-brand-dark">
          {t(
            "A temporary PIN is generated when you create the user. You'll see it once, to hand it over.",
            "Al crear el usuario se genera un PIN temporal. Lo verás una sola vez, para entregarlo.",
          )}
        </p>
      ) : (
        <label className="mt-5 flex items-center gap-3 text-[15px]">
          <input type="checkbox" checked={resetPin} onChange={(e) => setResetPin(e.target.checked)} className="h-5 w-5" />
          {t("Reset PIN (generate a new temporary PIN)", "Restablecer PIN (generar un PIN temporal nuevo)")}
        </label>
      )}

      <div className="mt-6 flex items-center justify-between">
        <span className="text-[17px] font-medium">{t("Active", "Activo")}</span>
        <Toggle checked={d.active} onChange={(v) => setD({ ...d, active: v })} label={t("Active", "Activo")} disabled={isLastAdmin && d.active} />
      </div>

      {initial.locked && (
        <Button variant="secondary" className="mt-4 w-full" disabled={pending} onClick={() => save(true)}>
          {t("Unlock (too many wrong PINs)", "Desbloquear (muchos PIN incorrectos)")}
        </Button>
      )}

      <ErrorText>{error}</ErrorText>
    </BottomSheet>
  );
}

/** Shown once after creating a user or resetting a PIN. The PIN is not stored in clear anywhere. */
function HandoverSheet({ handover, onClose }: { handover: Handover; onClose: () => void }) {
  const { t } = useT();
  return (
    <BottomSheet
      open
      title={t("Temporary PIN", "PIN temporal")}
      onClose={onClose}
      footer={
        <div className="pb-3">
          <Button className="w-full" onClick={onClose}>
            {t("Done, I've handed it over", "Listo, ya lo entregué")}
          </Button>
        </div>
      }
    >
      <p className="text-[15px] text-muted">{t("Give these details to", "Entrega estos datos a")}</p>
      <p className="text-xl font-bold capitalize">{handover.name}</p>
      <div className="mt-4 rounded-2xl bg-gray-100 p-4">
        <div className="text-xs text-muted">{t("Email", "Correo")}</div>
        <div className="break-all text-[17px] font-medium">{handover.email}</div>
        <div className="mt-3 text-xs text-muted">{t("Temporary PIN", "PIN temporal")}</div>
        <div className="font-mono text-4xl font-bold tracking-[0.3em]">{handover.pin}</div>
      </div>
      <p className="mt-3 text-sm text-amber-700">
        {t(
          "This PIN won't be shown again. At first sign-in they'll be asked to choose their own.",
          "Este PIN no se vuelve a mostrar. Al entrar la primera vez se le pedirá elegir el suyo.",
        )}
      </p>
    </BottomSheet>
  );
}
