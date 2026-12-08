import { redirect } from "next/navigation";
import { connection } from "next/server";
import { LangToggle } from "@/components/LangToggle";
import { getCurrentUser } from "@/lib/auth/session";
import { LoginForm } from "./LoginForm";

/** Email + PIN. The list of accounts is never public: each device only remembers its own recent ones. */
export default async function LoginPage() {
  await connection();
  const current = await getCurrentUser();
  if (current) redirect(current.mustChangePin ? "/change-pin" : "/log");

  return (
    <main className="mx-auto min-h-dvh max-w-lg px-4 pb-10 pt-[max(2.5rem,env(safe-area-inset-top))]">
      <div className="flex justify-end">
        <LangToggle />
      </div>
      <h1 className="mt-2 text-center text-2xl font-bold">BOH Waste</h1>
      <LoginForm />
    </main>
  );
}
