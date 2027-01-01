/** Who may see the setup screens after the first admin: no session goes to sign-in, a member is refused, an admin sees them. */
import type { Access } from "./access";

export type Gate = "sign-in" | "refuse" | "show";

export const setupGate = (a: Access): Gate => (!a.ok ? "sign-in" : a.me.role === "admin" ? "show" : "refuse");
