import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, requireApiUser, validationFailure } from "@/lib/api/server";

export async function PATCH(_request: Request, context: RouteContext<"/api/v1/courses/[id]/progress">) {
  const access = await requireApiUser();
  if (access.response) return access.response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return validationFailure();
  const { data: enrollment, error } = await access.supabase.from("course_enrollments").select("id").eq("course_id", id).eq("user_id", access.user.id).single();
  if (error || !enrollment) return apiFailure("Debes inscribirte en el curso antes de actualizar el progreso.", 403, "ENROLLMENT_REQUIRED");
  const { count } = await access.supabase.from("course_lessons").select("id", { count: "exact", head: true }).eq("course_id", id);
  const { data: current } = await access.supabase.from("course_progress").select("completed_lessons").eq("enrollment_id", enrollment.id).maybeSingle();
  const completed = Math.min(count ?? 0, (current?.completed_lessons ?? 0) + 1);
  const { error: progressError } = await access.supabase.from("course_progress").upsert({ enrollment_id: enrollment.id, completed_lessons: completed, updated_at: new Date().toISOString() });
  return progressError ? databaseFailure() : apiSuccess({ completed });
}
