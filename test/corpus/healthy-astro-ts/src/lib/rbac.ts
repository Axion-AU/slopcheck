import type { Member } from "./types.ts";

export type Role = "member" | "moderator";

export function canModerate(member: Member): boolean {
  return member.role === "moderator";
}
