import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiRole, validationFailure } from "@/lib/api/server";

const actionSchema = z.object({ reportId: z.uuid(), action: z.enum(["resuelto", "descartado", "pausado", "suspendido"]), reason: z.string().trim().max(500) });

export async function GET() {
  const access = await requireApiRole(["moderador", "super"]);
  if (access.response) return access.response;
  const { data: reportData, error } = await access.supabase.from("reports").select("id,reporter_id,target_type,target_id,reason,details,status,created_at,resolved_by,resolved_at").order("created_at", { ascending: false });
  if (error) return databaseFailure();
  const serviceIds = (reportData ?? []).filter((report) => report.target_type === "service").map((report) => report.target_id);
  const profileIds = (reportData ?? []).filter((report) => report.target_type === "profile").map((report) => report.target_id);
  const [{ data: services, error: serviceError }, { data: profiles, error: profileError }] = await Promise.all([
    serviceIds.length ? access.supabase.from("services").select("id,title,category,description,status,owner_id").in("id", serviceIds) : Promise.resolve({ data: [], error: null }),
    profileIds.length ? access.supabase.from("profiles").select("id,public_name,bio,role,is_suspended").in("id", profileIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (serviceError || profileError) return databaseFailure();
  const serviceMap = new Map((services ?? []).map((item) => [item.id, item]));
  const profileMap = new Map((profiles ?? []).map((item) => [item.id, item]));
  const ratingTargetIds = [...new Set([...profileIds, ...(services ?? []).map((item) => item.owner_id)])];
  const { data: ratings, error: ratingError } = ratingTargetIds.length ? await access.supabase.from("ratings").select("target_id,stars").in("target_id", ratingTargetIds) : { data: [], error: null };
  if (ratingError) return databaseFailure();
  const ratingMap = new Map<string, { total: number; count: number }>();
  (ratings ?? []).forEach((rating) => { const current = ratingMap.get(rating.target_id) ?? { total: 0, count: 0 }; ratingMap.set(rating.target_id, { total: current.total + rating.stars, count: current.count + 1 }); });
  const reports = (reportData ?? []).map((report) => {
    const service = serviceMap.get(report.target_id);
    const profile = profileMap.get(report.target_id);
    const ratingTarget = service?.owner_id ?? profile?.id;
    const rating = ratingTarget ? ratingMap.get(ratingTarget) : undefined;
    const score = rating ? `${(rating.total / rating.count).toFixed(1)} estrellas (${rating.count} valoraciones)` : "Sin valoraciones";
    return { ...report, target_label: service?.title ?? profile?.public_name ?? `${report.target_type} · ${report.target_id.slice(0, 8)}`, target_details: service ? `${service.category} · ${service.description} · Estado: ${service.status} · ${score}` : profile ? `${profile.bio || "Sin biografía"} · ${profile.is_suspended ? "Suspendido" : "Activo"} · ${score}` : report.details || "Sin detalles adicionales" };
  });
  const [{ count: serviceCount }, { count: profileCount }] = await Promise.all([
    access.supabase.from("services").select("id", { count: "exact", head: true }).eq("status", "activo"),
    access.supabase.from("profiles").select("id", { count: "exact", head: true }),
  ]);
  return apiSuccess({ reports, activeServices: serviceCount ?? 0, registeredProfiles: profileCount ?? 0 });
}

export async function POST(request: Request) {
  const access = await requireApiRole(["moderador", "super"]);
  if (access.response) return access.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = actionSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  if ((input.data.action === "pausado" || input.data.action === "suspendido") && input.data.reason.length < 2) return apiFailure("Esta acción requiere un motivo de al menos 2 caracteres.", 422, "REASON_REQUIRED");
  const { data: report, error: reportLookupError } = await access.supabase.from("reports").select("target_type,target_id,status").eq("id", input.data.reportId).single();
  if (reportLookupError || !report) return apiFailure("No encontramos este reporte.", 404, "REPORT_NOT_FOUND");
  if (report.status !== "pendiente") return apiFailure("Este reporte ya fue revisado.", 409, "REPORT_ALREADY_REVIEWED");
  let targetError = null;
  if (input.data.action === "pausado" && report.target_type === "service") targetError = (await access.supabase.from("services").update({ status: "pausado", updated_at: new Date().toISOString() }).eq("id", report.target_id)).error;
  if (input.data.action === "suspendido" && report.target_type === "profile") targetError = (await access.supabase.from("profiles").update({ is_suspended: true, updated_at: new Date().toISOString() }).eq("id", report.target_id)).error;
  if (input.data.action === "pausado" && report.target_type !== "service" || input.data.action === "suspendido" && report.target_type !== "profile") return validationFailure();
  if (targetError) return databaseFailure();
  const reportStatus = input.data.action === "descartado" ? "descartado" : "resuelto";
  const { error: updateError } = await access.supabase.from("reports").update({ status: reportStatus, resolved_by: access.user.id, resolved_at: new Date().toISOString() }).eq("id", input.data.reportId);
  const { error: auditError } = await access.supabase.from("audit_logs").insert({ moderator_id: access.user.id, action: input.data.action, target_type: report.target_type, target_id: report.target_id, reason: input.data.reason || null });
  if (updateError || auditError) return apiFailure("La acción se aplicó, pero no pudimos completar el registro de auditoría.", 500, "AUDIT_WRITE_FAILED");
  return apiSuccess({ completed: true });
}
