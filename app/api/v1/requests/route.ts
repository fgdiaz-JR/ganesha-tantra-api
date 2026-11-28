import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiUser, validationFailure } from "@/lib/api/server";

const createSchema = z.object({ service_id: z.uuid(), message: z.string().trim().min(1).max(1000) });
const updateSchema = z.object({ id: z.uuid(), status: z.enum(["aceptada", "rechazada", "cancelada", "completada"]) });

export async function GET() {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const { data, error } = await context.supabase.from("requests").select("id,sender_id,receiver_id,service_id,message,status,created_at,services(title)").or(`sender_id.eq.${context.user.id},receiver_id.eq.${context.user.id}`).order("created_at", { ascending: false });
  if (error) return databaseFailure();
  const otherIds = [...new Set((data ?? []).map((item) => item.sender_id === context.user.id ? item.receiver_id : item.sender_id))];
  const { data: profiles, error: profileError } = otherIds.length ? await context.supabase.from("public_profiles").select("id,public_name").in("id", otherIds) : { data: [], error: null };
  if (profileError) return databaseFailure();
  const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.public_name]));
  const requests = (data ?? []).map((item) => {
    const otherId = item.sender_id === context.user.id ? item.receiver_id : item.sender_id;
    const service = Array.isArray(item.services) ? item.services[0] : item.services;
    return { ...item, service_title: service?.title ?? "Servicio no disponible", other_name: names.get(otherId) ?? "Talento de la comunidad", other_id: otherId, has_rating: false };
  });
  const completedIds = requests.filter((item) => item.status === "completada").map((item) => item.id);
  if (completedIds.length) {
    const { data: ratings, error: ratingsError } = await context.supabase.from("ratings").select("request_id").in("request_id", completedIds).eq("author_id", context.user.id);
    if (ratingsError) return databaseFailure();
    const rated = new Set((ratings ?? []).map((rating) => rating.request_id));
    requests.forEach((item) => { item.has_rating = rated.has(item.id); });
  }
  const acceptedIds = requests.filter((item) => item.status === "aceptada" || item.status === "completada").map((item) => item.id);
  const { data: conversationRows, error: conversationError } = acceptedIds.length
    ? await context.supabase.from("conversations").select("id,request_id").in("request_id", acceptedIds)
    : { data: [], error: null };
  if (conversationError) return databaseFailure();
  const conversations = (conversationRows ?? []).flatMap((item) => {
    const request = requests.find((row) => row.id === item.request_id);
    return request ? [{ ...item, request }] : [];
  });
  return apiSuccess({ requests, conversations, userId: context.user.id });
}

export async function POST(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = createSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const { data: service, error: serviceError } = await context.supabase.from("services").select("owner_id,status").eq("id", input.data.service_id).single();
  if (serviceError || service?.status !== "activo") return apiFailure("Este servicio ya no está disponible.", 404, "SERVICE_UNAVAILABLE");
  if (service.owner_id === context.user.id) return apiFailure("No puedes solicitar tu propio servicio.", 422, "OWN_SERVICE");
  const { data, error } = await context.supabase.from("requests").insert({ sender_id: context.user.id, receiver_id: service.owner_id, service_id: input.data.service_id, message: input.data.message }).select("id").single();
  if (error?.code === "23505") return apiFailure("Ya tienes una solicitud para este servicio.", 409, "DUPLICATE_REQUEST");
  if (error || !data) return databaseFailure();
  return apiSuccess({ id: data.id }, 201);
}

export async function PATCH(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = updateSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const { data: current, error: currentError } = await context.supabase.from("requests").select("id,sender_id,receiver_id,status").eq("id", input.data.id).single();
  if (currentError || !current) return apiFailure("No encontramos esta solicitud.", 404, "REQUEST_NOT_FOUND");
  const isSender = current.sender_id === context.user.id;
  const isReceiver = current.receiver_id === context.user.id;
  const allowed = current.status === "pendiente"
    ? (input.data.status === "cancelada" && isSender) || ((input.data.status === "aceptada" || input.data.status === "rechazada") && isReceiver)
    : current.status === "aceptada" && input.data.status === "completada" && (isSender || isReceiver);
  if (!allowed) return apiFailure("No puedes cambiar esta solicitud a ese estado.", 403, "INVALID_TRANSITION");
  const { error } = await context.supabase.from("requests").update({ status: input.data.status, updated_at: new Date().toISOString() }).eq("id", current.id);
  if (error) return databaseFailure();
  if (input.data.status === "aceptada") {
    const { error: conversationError } = await context.supabase.from("conversations").insert({ request_id: current.id });
    if (conversationError && conversationError.code !== "23505") return apiFailure("La solicitud se aceptó, pero no pudimos abrir la conversación.", 500, "CONVERSATION_CREATE_FAILED");
  }
  return apiSuccess({ updated: true });
}
