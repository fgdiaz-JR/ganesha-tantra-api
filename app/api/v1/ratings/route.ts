import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiUser, validationFailure } from "@/lib/api/server";

const ratingSchema = z.object({ request_id: z.uuid(), stars: z.number().int().min(1).max(5), review: z.string().trim().max(250) });

export async function POST(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = ratingSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const { data: requestData, error: requestError } = await context.supabase.from("requests").select("sender_id,receiver_id,status").eq("id", input.data.request_id).single();
  if (requestError || !requestData || requestData.status !== "completada" || ![requestData.sender_id, requestData.receiver_id].includes(context.user.id)) {
    return apiFailure("Solo puedes valorar un trueque completado en el que participaste.", 403, "RATING_NOT_ALLOWED");
  }
  const targetId = requestData.sender_id === context.user.id ? requestData.receiver_id : requestData.sender_id;
  const { error } = await context.supabase.from("ratings").insert({ request_id: input.data.request_id, author_id: context.user.id, target_id: targetId, stars: input.data.stars, review: input.data.review || null });
  if (error?.code === "23505") return apiFailure("Ya calificaste este trueque.", 409, "DUPLICATE_RATING");
  if (error) return databaseFailure();
  return apiSuccess({ saved: true }, 201);
}
