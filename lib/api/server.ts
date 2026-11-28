import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export type AppRole = "ciudadano" | "moderador" | "super";
type ApiContext = Awaited<ReturnType<typeof getApiContext>>;
type AuthenticatedContext = Omit<ApiContext, "user"> & { user: NonNullable<ApiContext["user"]> };
type ApiAccess = (ApiContext & { response: NextResponse }) | (AuthenticatedContext & { response: null });

export function apiSuccess<T>(data: T, status = 200) {
  return NextResponse.json({ data }, { status });
}

export function apiFailure(message: string, status = 400, code = "REQUEST_ERROR") {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function getApiContext() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { supabase, user: null, role: null as AppRole | null };

  const { data: profile } = await supabase.from("profiles").select("role,is_suspended").eq("id", user.id).maybeSingle();
  if (profile?.is_suspended) return { supabase, user: null, role: null as AppRole | null };
  return { supabase, user, role: (profile?.role ?? null) as AppRole | null };
}

export async function requireApiUser(): Promise<ApiAccess> {
  const context = await getApiContext();
  if (!context.user) return { ...context, response: apiFailure("Inicia sesión para continuar.", 401, "UNAUTHENTICATED") };
  return { ...context, user: context.user, response: null };
}

export async function requireApiRole(roles: AppRole[]): Promise<ApiAccess> {
  const context = await requireApiUser();
  if (context.response) return context;
  if (!context.role || !roles.includes(context.role)) {
    return { ...context, response: apiFailure("No tienes permiso para realizar esta acción.", 403, "FORBIDDEN") };
  }
  return context;
}

export async function readJson(request: Request) {
  try {
    return { value: await request.json() as unknown, error: null };
  } catch {
    return { value: null, error: apiFailure("El cuerpo de la solicitud no es JSON válido.", 400, "INVALID_JSON") };
  }
}

export function validationFailure() {
  return apiFailure("Revisa los datos ingresados e inténtalo de nuevo.", 422, "VALIDATION_ERROR");
}

export function databaseFailure() {
  return apiFailure("No pudimos completar la operación. Inténtalo de nuevo.", 500, "DATABASE_ERROR");
}
