import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, readJson, requireApiRole, validationFailure } from "@/lib/api/server";

const prepareSchema = z.object({ action: z.literal("prepare"), courseId: z.uuid(), lessonId: z.uuid(), kind: z.enum(["video", "guide", "captions"]), fileName: z.string().trim().min(1).max(255), contentType: z.string(), size: z.number().int().positive() });
const completeSchema = z.object({ action: z.literal("complete"), courseId: z.uuid(), lessonId: z.uuid(), kind: z.enum(["video", "guide", "captions"]), path: z.string().min(1), fileName: z.string().trim().min(1).max(255) });

export async function POST(request: Request) {
  const access = await requireApiRole(["moderador", "super"]);
  if (access.response) return access.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = prepareSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const allowedTypes = input.data.kind === "video" ? ["video/mp4", "video/webm", "video/quicktime"] : input.data.kind === "guide" ? ["application/pdf"] : ["text/vtt"];
  const maxBytes = input.data.kind === "video" ? 200 * 1024 * 1024 : input.data.kind === "guide" ? 10 * 1024 * 1024 : 2 * 1024 * 1024;
  if (!allowedTypes.includes(input.data.contentType) || input.data.size > maxBytes) return apiFailure("El formato o tamaño del archivo no está permitido.", 422, "INVALID_MATERIAL");
  const { data: lesson, error } = await access.supabase.from("course_lessons").select("id").eq("id", input.data.lessonId).eq("course_id", input.data.courseId).single();
  if (error || !lesson) return apiFailure("No encontramos la lección.", 404, "LESSON_NOT_FOUND");
  const safeName = input.data.fileName.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").toLowerCase().slice(-100);
  const path = `${input.data.courseId}/${input.data.lessonId}/${input.data.kind}-${crypto.randomUUID()}-${safeName}`;
  const { data, error: signedError } = await access.supabase.storage.from("course-materials").createSignedUploadUrl(path);
  if (signedError || !data) return apiFailure("No pudimos autorizar la carga del material.", 500, "UPLOAD_SIGNING_FAILED");
  return apiSuccess({ path: data.path, token: data.token });
}

export async function PATCH(request: Request) {
  const access = await requireApiRole(["moderador", "super"]);
  if (access.response) return access.response;
  const parsed = await readJson(request);
  if (parsed.error) return parsed.error;
  const input = completeSchema.safeParse(parsed.value);
  if (!input.success) return validationFailure();
  const expectedPrefix = `${input.data.courseId}/${input.data.lessonId}/${input.data.kind}-`;
  if (!input.data.path.startsWith(expectedPrefix)) return validationFailure();
  const folder = `${input.data.courseId}/${input.data.lessonId}`;
  const { data: files, error: listError } = await access.supabase.storage.from("course-materials").list(folder);
  if (listError || !files?.some((file) => `${folder}/${file.name}` === input.data.path)) return apiFailure("No encontramos el archivo cargado.", 404, "UPLOAD_NOT_FOUND");
  const { data: lesson, error } = await access.supabase.from("course_lessons").select("video_path,guide_path,captions_path").eq("id", input.data.lessonId).eq("course_id", input.data.courseId).single();
  if (error || !lesson) return apiFailure("No encontramos la lección.", 404, "LESSON_NOT_FOUND");
  const oldPath = input.data.kind === "video" ? lesson.video_path : input.data.kind === "guide" ? lesson.guide_path : lesson.captions_path;
  const patch = input.data.kind === "video" ? { video_path: input.data.path, video_name: input.data.fileName } : input.data.kind === "guide" ? { guide_path: input.data.path, guide_name: input.data.fileName } : { captions_path: input.data.path, captions_name: input.data.fileName };
  const { error: updateError } = await access.supabase.from("course_lessons").update(patch).eq("id", input.data.lessonId);
  if (updateError) return databaseFailure();
  if (oldPath && oldPath !== input.data.path) await access.supabase.storage.from("course-materials").remove([oldPath]);
  return apiSuccess({ saved: true });
}
