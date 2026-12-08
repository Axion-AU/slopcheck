import { canModerate } from "../../../lib/rbac.ts";

export function POST(member: { id: string; role: "member" | "moderator" }) {
  return { allowed: canModerate(member) };
}
