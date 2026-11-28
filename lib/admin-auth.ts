import { getSessionUser, type UserProfile } from "./supabase/server";

export async function requireAdminSession(): Promise<{
  userId: string;
  profile: UserProfile;
} | null> {
  const { user, profile } = await getSessionUser();
  if (!user || !profile || profile.role !== "admin") {
    return null;
  }
  return { userId: user.id, profile };
}
