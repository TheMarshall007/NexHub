export type DiscordAccess = "read" | "manage" | "admin";

export interface DiscordRolePolicy {
  adminUserIds: readonly string[];
  adminRoleIds: readonly string[];
  managerRoleIds: readonly string[];
  viewerRoleIds: readonly string[];
}

export function hasDiscordAccess(
  userId: string,
  memberRoleIds: readonly string[],
  required: DiscordAccess,
  policy: DiscordRolePolicy,
): boolean {
  if (policy.adminUserIds.includes(userId)) return true;
  const roles = new Set(memberRoleIds);
  if (policy.adminRoleIds.some((id) => roles.has(id))) return true;
  if (required === "admin") return false;
  if (policy.managerRoleIds.some((id) => roles.has(id))) return true;
  return required === "read" && policy.viewerRoleIds.some((id) => roles.has(id));
}
