import type { Role } from "./rbac.ts";

export interface Member {
  id: string;
  role: Role;
}
