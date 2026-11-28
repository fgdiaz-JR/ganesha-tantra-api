import { z } from "zod";
import { apiFailure, apiSuccess, databaseFailure, requireApiUser, validationFailure } from "@/lib/api/server";

const profileSchema = z.object({
  public_name: z.string().trim().min(2).max(80),
  bio: z.string().trim().max(280),
  location: z.string().trim().max(120),
  availability: z.string().trim().max(120),
  experience: z.string().trim().max(800),
  portfolio_url: z.union([z.literal(""), z.url()]),
  skills: z.array(z.string().trim().min(2).max(40)).max(10),
});

export async function GET() {
  const context = await requireApiUser();
  if (context.response) return context.response;
  const [{ data: profile, error: profileError }, { data: skills, error: skillsError }] = await Promise.all([
    context.supabase.from("profiles").select("public_name,bio,location,availability,experience,portfolio_url,avatar_path").eq("id", context.user.id).single(),
    context.supabase.from("skills").select("title").eq("profile_id", context.user.id).eq("status", "activa").order("created_at"),
  ]);
  if (profileError || skillsError) return databaseFailure();
  const avatarUrl = profile.avatar_path ? context.supabase.storage.from("avatars").getPublicUrl(profile.avatar_path).data.publicUrl : null;
  return apiSuccess({ profile, skills: (skills ?? []).map((skill) => skill.title), avatarUrl });
}

export async function PUT(request: Request) {
  const context = await requireApiUser();
  if (context.response) return context.response;
  let formData: FormData;
  try { formData = await request.formData(); } catch { return apiFailure("No pudimos leer los datos del perfil.", 400, "INVALID_FORM"); }

  let skillsInput: unknown;
  try { skillsInput = JSON.parse(String(formData.get("skills") ?? "[]")); } catch { return validationFailure(); }
  const input = profileSchema.safeParse({
    public_name: formData.get("public_name"), bio: formData.get("bio") ?? "", location: formData.get("location") ?? "",
    availability: formData.get("availability") ?? "", experience: formData.get("experience") ?? "",
    portfolio_url: formData.get("portfolio_url") ?? "", skills: skillsInput,
  });
  if (!input.success) return validationFailure();

  const avatar = formData.get("avatar");
  let avatarPath: string | null | undefined;
  if (avatar instanceof File && avatar.size > 0) {
    if (avatar.size > 5 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(avatar.type)) return apiFailure("El avatar debe ser PNG, JPG o WEBP y pesar menos de 5 MB.", 422, "INVALID_AVATAR");
    const extension = avatar.type === "image/png" ? "png" : avatar.type === "image/webp" ? "webp" : "jpg";
    avatarPath = `${context.user.id}/${crypto.randomUUID()}.${extension}`;
    const { error } = await context.supabase.storage.from("avatars").upload(avatarPath, avatar, { contentType: avatar.type, upsert: false });
    if (error) return apiFailure("No pudimos subir la foto de perfil.", 422, "AVATAR_UPLOAD_FAILED");
  }

  const { data: previousProfile } = await context.supabase.from("profiles").select("avatar_path").eq("id", context.user.id).maybeSingle();
  const { error: profileError } = await context.supabase.from("profiles").upsert({
    id: context.user.id, public_name: input.data.public_name, bio: input.data.bio || null,
    location: input.data.location || null, availability: input.data.availability || null,
    experience: input.data.experience || null, portfolio_url: input.data.portfolio_url || null,
    ...(avatarPath ? { avatar_path: avatarPath } : {}), updated_at: new Date().toISOString(),
  });
  if (profileError) {
    if (avatarPath) await context.supabase.storage.from("avatars").remove([avatarPath]);
    return databaseFailure();
  }

  const { data: existingSkills, error: existingError } = await context.supabase.from("skills").select("id,title").eq("profile_id", context.user.id);
  if (existingError) return databaseFailure();
  const activeTitles = new Set(input.data.skills.map((skill) => skill.toLowerCase()));
  const removedIds = (existingSkills ?? []).filter((skill) => !activeTitles.has(skill.title.toLowerCase())).map((skill) => skill.id);
  if (removedIds.length) {
    const { error } = await context.supabase.from("skills").update({ status: "oculta" }).in("id", removedIds);
    if (error) return databaseFailure();
  }
  if (input.data.skills.length) {
    const { error } = await context.supabase.from("skills").upsert(input.data.skills.map((title) => ({ profile_id: context.user.id, title, status: "activa" })), { onConflict: "profile_id,title" });
    if (error) return databaseFailure();
  }
  if (avatarPath && previousProfile?.avatar_path && previousProfile.avatar_path !== avatarPath) {
    await context.supabase.storage.from("avatars").remove([previousProfile.avatar_path]);
  }
  const savedAvatarPath = avatarPath ?? previousProfile?.avatar_path ?? null;
  const avatarUrl = savedAvatarPath ? context.supabase.storage.from("avatars").getPublicUrl(savedAvatarPath).data.publicUrl : null;
  return apiSuccess({ saved: true, avatarPath: savedAvatarPath, avatarUrl });
}
