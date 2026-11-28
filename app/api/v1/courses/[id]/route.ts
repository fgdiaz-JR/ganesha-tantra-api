import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, getApiContext, readJson, requireApiRole, validationFailure } from "@/lib/api/server";

const updateSchema = z.object({ action: z.enum(["update", "publish", "archive"]), category: z.enum(["Oficios Prácticos", "Tecnología y Competencias Digitales", "Emprendimiento y Finanzas"]).optional(), title: z.string().trim().min(2).max(120).optional(), description: z.string().trim().min(10).max(1000).optional(), lessons: z.array(z.object({ id: z.uuid().optional(), title: z.string().trim().min(2).max(120), content: z.string().trim().min(10).max(5000) })).optional() });

export async function GET(request: Request, context: RouteContext<"/api/v1/courses/[id]">) {
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return validationFailure();
  const manage = new URL(request.url).searchParams.get("manage") === "true";
  let access = await getApiContext();
  if (manage) {
    const roleAccess = await requireApiRole(["moderador", "super"]);
    if (roleAccess.response) return roleAccess.response;
    access = roleAccess;
  }
  const { data: course, error: courseError } = await access.supabase.from("courses").select("id,category,title,description,status").eq("id", id).single();
  if (courseError || !course) return apiFailure("No encontramos el curso.", 404, "COURSE_NOT_FOUND");
  if (!manage && course.status !== "publicado") return apiFailure("Este curso no está disponible.", 404, "COURSE_NOT_FOUND");
  if (!manage && !access.user) return apiSuccess({ course, lessons: [], enrollment: null, requiresLogin: true, requiresEnrollment: false });
  let enrollment: { id: string; completed: number } | null = null;
  if (!manage && access.user) {
    const { data } = await access.supabase.from("course_enrollments").select("id").eq("course_id", id).eq("user_id", access.user.id).maybeSingle();
    if (!data) return apiSuccess({ course, lessons: [], enrollment: null, requiresLogin: false, requiresEnrollment: true });
    const { data: progress } = await access.supabase.from("course_progress").select("completed_lessons").eq("enrollment_id", data.id).maybeSingle();
    enrollment = { id: data.id, completed: progress?.completed_lessons ?? 0 };
  }
  const { data: lessons, error } = await access.supabase.from("course_lessons").select("id,title,content,sort_order,video_path,video_name,guide_path,guide_name,captions_path,captions_name").eq("course_id", id).order("sort_order");
  if (error) return databaseFailure();
  const hydratedLessons = await Promise.all((lessons ?? []).map(async (lesson) => {
    const [{ data: video }, { data: guide }] = await Promise.all([
      lesson.video_path ? access.supabase.storage.from("course-materials").createSignedUrl(lesson.video_path, 3600) : Promise.resolve({ data: null }),
      lesson.guide_path ? access.supabase.storage.from("course-materials").createSignedUrl(lesson.guide_path, 3600) : Promise.resolve({ data: null }),
    ]);
    const { data: captions } = lesson.captions_path ? await access.supabase.storage.from("course-materials").createSignedUrl(lesson.captions_path, 3600) : { data: null };
    return { ...lesson, videoUrl: video?.signedUrl ?? null, guideUrl: guide?.signedUrl ?? null, captionsUrl: captions?.signedUrl ?? null };
  }));
  return apiSuccess({ course, lessons: hydratedLessons, enrollment, requiresLogin: false, requiresEnrollment: false });
}

export async function PATCH(request: Request, context: RouteContext<"/api/v1/courses/[id]">) {
  const access = await requireApiRole(["moderador", "super"]);
  if (access.response) return access.response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return validationFailure();
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = updateSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const { data: course, error: courseError } = await access.supabase.from("courses").select("id,status").eq("id", id).single();
  if (courseError || !course) return apiFailure("No encontramos el curso.", 404, "COURSE_NOT_FOUND");
  if (input.data.action === "publish" || input.data.action === "archive") {
    if (input.data.action === "publish") {
      const { count, error } = await access.supabase.from("course_lessons").select("id", { count: "exact", head: true }).eq("course_id", id);
      if (error || !count) return apiFailure("Añade al menos una lección antes de publicar el curso.", 422, "LESSONS_REQUIRED");
      const { data: videos, error: videoError } = await access.supabase.from("course_lessons").select("id").eq("course_id", id).not("video_path", "is", null).is("captions_path", null);
      if (videoError) return databaseFailure();
      if (videos?.length) return apiFailure("Añade subtítulos en formato VTT a cada video antes de publicar el curso.", 422, "CAPTIONS_REQUIRED");
    }
    const { error } = await access.supabase.from("courses").update({ status: input.data.action === "publish" ? "publicado" : "archivado", updated_at: new Date().toISOString() }).eq("id", id);
    return error ? databaseFailure() : apiSuccess({ updated: true });
  }
  if (!input.data.title || !input.data.description || !input.data.category || !input.data.lessons?.length) return validationFailure();
  const { error: updateError } = await access.supabase.from("courses").update({ title: input.data.title, description: input.data.description, category: input.data.category, updated_at: new Date().toISOString() }).eq("id", id);
  if (updateError) return databaseFailure();
  for (const [sort_order, lesson] of input.data.lessons.entries()) {
    const result = lesson.id
      ? await access.supabase.from("course_lessons").update({ title: lesson.title, content: lesson.content, sort_order }).eq("id", lesson.id).eq("course_id", id)
      : await access.supabase.from("course_lessons").insert({ course_id: id, title: lesson.title, content: lesson.content, sort_order });
    if (result.error) return databaseFailure();
  }
  const { data: lessons, error: lessonsError } = await access.supabase.from("course_lessons").select("id,title,content,sort_order,video_path,video_name,guide_path,guide_name,captions_path,captions_name").eq("course_id", id).order("sort_order");
  if (lessonsError) return databaseFailure();
  return apiSuccess({ updated: true, lessons: lessons ?? [] });
}
