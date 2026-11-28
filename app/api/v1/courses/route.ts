import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiRole, requireApiUser, validationFailure } from "@/lib/api/server";
import { createClient } from "@/lib/supabase/server";

const createSchema = z.object({ action: z.literal("create"), category: z.enum(["Oficios Prácticos", "Tecnología y Competencias Digitales", "Emprendimiento y Finanzas"]), title: z.string().trim().min(2).max(120), description: z.string().trim().min(10).max(1000), lessons: z.array(z.object({ title: z.string().trim().min(2).max(120), content: z.string().trim().min(10).max(5000) })).min(1) });
const enrollSchema = z.object({ action: z.literal("enroll"), courseId: z.uuid() });

export async function GET(request: Request) {
  const manage = new URL(request.url).searchParams.get("manage") === "true";
  const access = manage ? await requireApiRole(["moderador", "super"]) : null;
  if (access?.response) return access.response;
  const supabase = access?.supabase ?? await createClient();
  const query = supabase.from("courses").select("id,category,title,description,status,created_at").order("created_at", { ascending: false });
  const { data, error } = manage ? await query : await query.eq("status", "publicado");
  if (error) return databaseFailure();
  return apiSuccess({ courses: data ?? [] });
}

export async function POST(request: Request) {
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const action = z.discriminatedUnion("action", [createSchema, enrollSchema]).safeParse(parsed.value);
  if (!action.success) return validationFailure();
  if (action.data.action === "create") {
    const context = await requireApiRole(["moderador", "super"]);
    if (context.response) return context.response;
    const { data: course, error } = await context.supabase.from("courses").insert({ creator_id: context.user.id, category: action.data.category, title: action.data.title, description: action.data.description, status: "borrador" }).select("id").single();
    if (error || !course) return databaseFailure();
    const { error: lessonError } = await context.supabase.from("course_lessons").insert(action.data.lessons.map((lesson, index) => ({ course_id: course.id, title: lesson.title, content: lesson.content, sort_order: index })));
    if (lessonError) {
      await context.supabase.from("courses").delete().eq("id", course.id);
      return databaseFailure();
    }
    return apiSuccess({ id: course.id }, 201);
  }
  const context = await requireApiUser();
  if (context.response) return context.response;
  const { data, error } = await context.supabase.from("course_enrollments").insert({ course_id: action.data.courseId, user_id: context.user.id }).select("id").single();
  if (error?.code === "23505") return apiFailure("Ya estás inscrita en este curso.", 409, "ALREADY_ENROLLED");
  if (error || !data) return databaseFailure();
  return apiSuccess({ enrollment: { id: data.id, course_id: action.data.courseId, user_id: context.user.id }, completed: 0 }, 201);
}
