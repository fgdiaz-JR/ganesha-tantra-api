import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiRole, validationFailure } from "@/lib/api/server";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("change-role"), profileId: z.uuid(), role: z.enum(["ciudadano", "moderador", "super"]) }),
  z.object({ action: z.literal("toggle-suspension"), profileId: z.uuid() }),
  z.object({ action: z.literal("review-request"), requestId: z.uuid(), decision: z.enum(["approve", "reject"]) }),
]);

export async function GET() {
  const access = await requireApiRole(["super"]);
  if (access.response) return access.response;
  const { error: syncError } = await access.supabase.rpc("sync_admin_requests");
  if (syncError) return databaseFailure();
  await access.supabase.rpc("expire_admin_requests");
  const [{ data: profiles, error: profileError }, { data: requests, error: requestError }] = await Promise.all([
    access.supabase.from("profiles").select("id,public_name,role,is_suspended").order("public_name"),
    access.supabase.from("admin_requests").select("id,user_id,status,confirmed_at,expires_at").order("requested_at", { ascending: false }),
  ]);
  if (profileError || requestError) return databaseFailure();
  const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.public_name]));
  return apiSuccess({ profiles: profiles ?? [], requests: (requests ?? []).map((request) => ({ ...request, profile_name: names.get(request.user_id) ?? request.user_id.slice(0, 8) })) });
}

export async function POST(request: Request) {
  const access = await requireApiRole(["super"]);
  if (access.response) return access.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = actionSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  if (input.data.action === "review-request") {
    const functionName = input.data.decision === "approve" ? "approve_admin_request" : "reject_admin_request";
    const { data, error } = await access.supabase.rpc(functionName, { request_id: input.data.requestId, rejection_reason: input.data.decision === "reject" ? "Solicitud rechazada por Super" : undefined });
    if (error || data === false) return apiFailure("La solicitud ya expiró o no pudo procesarse.", 409, "REQUEST_EXPIRED");
    return apiSuccess({ completed: true });
  }
  const { data: target, error: targetError } = await access.supabase.from("profiles").select("id,role,is_suspended").eq("id", input.data.profileId).single();
  if (targetError || !target) return apiFailure("No encontramos ese perfil.", 404, "PROFILE_NOT_FOUND");
  if (target.id === access.user.id && input.data.action === "toggle-suspension") return apiFailure("No puedes suspender tu propia cuenta.", 422, "SELF_SUSPENSION");
  const nextSuspension = !target.is_suspended;
  const { error } = await access.supabase.from("profiles").update(input.data.action === "change-role" ? { role: input.data.role, updated_at: new Date().toISOString() } : { is_suspended: nextSuspension, updated_at: new Date().toISOString() }).eq("id", target.id);
  if (error) return databaseFailure();
  const action = input.data.action === "change-role" ? "cambiar_rol" : nextSuspension ? "suspender_cuenta" : "reactivar_cuenta";
  const reason = input.data.action === "change-role" ? `${target.role} -> ${input.data.role}` : nextSuspension ? "Suspensión gestionada por Super" : "Reactivación gestionada por Super";
  const { error: auditError } = await access.supabase.from("audit_logs").insert({ moderator_id: access.user.id, action, target_type: "profile", target_id: target.id, reason });
  if (auditError) return apiFailure("El cambio se guardó, pero no pudimos registrarlo en la auditoría.", 500, "AUDIT_WRITE_FAILED");
  return apiSuccess({ completed: true, role: input.data.action === "change-role" ? input.data.role : target.role, is_suspended: input.data.action === "toggle-suspension" ? nextSuspension : target.is_suspended });
}
