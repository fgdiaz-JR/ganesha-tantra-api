import { z } from "zod";
import { apiFailure, apiSuccess, getApiContext, readJson, validationFailure } from "@/lib/api/server";
import { createClient } from "@/lib/supabase/server";

const authSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("login"), email: z.email(), password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("register"), email: z.email(), password: z.string().min(8).max(128), publicName: z.string().trim().min(2).max(80), requestAdmin: z.boolean() }),
]);

export async function GET() {
  const { user, role } = await getApiContext();
  return apiSuccess({ user: user ? { id: user.id, email: user.email } : null, role });
}

export async function POST(request: Request) {
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = authSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();

  const supabase = await createClient();
  if (input.data.action === "login") {
    const { data, error } = await supabase.auth.signInWithPassword({ email: input.data.email, password: input.data.password });
    if (error || !data.user) return apiFailure("No pudimos iniciar sesión. Revisa tu correo y contraseña.", 401, "INVALID_CREDENTIALS");
    return apiSuccess({ user: { id: data.user.id, email: data.user.email } });
  }

  const { data, error } = await supabase.auth.signUp({
    email: input.data.email,
    password: input.data.password,
    options: { data: { public_name: input.data.publicName, request_admin: input.data.requestAdmin } },
  });
  if (error) {
    const text = error.message.toLowerCase();
    if (text.includes("already registered")) return apiFailure("Este correo ya tiene una cuenta. Prueba iniciar sesión.", 409, "EMAIL_REGISTERED");
    if (text.includes("rate limit")) return apiFailure("Se alcanzó el límite temporal de registros. Espera unos minutos e inténtalo de nuevo.", 429, "RATE_LIMITED");
    return apiFailure("No pudimos crear la cuenta. Revisa el correo y la contraseña e inténtalo de nuevo.", 422, "REGISTRATION_FAILED");
  }
  return apiSuccess({ authenticated: Boolean(data.session), message: data.session ? "Tu cuenta está lista." : "Revisa tu correo para confirmar la cuenta." }, 201);
}

export async function DELETE() {
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut();
  if (error) return apiFailure("No pudimos cerrar la sesión.", 500, "SIGN_OUT_FAILED");
  return apiSuccess({ signedOut: true });
}
