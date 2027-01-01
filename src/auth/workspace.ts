/** The caller and the workspace of the current request. An installation has one workspace, made by the first migration. */
import { cache } from "react";

import { DEFAULT_WORKSPACE_ID } from "@/db/schema";
import { RefusedError, type Who } from "@/server/bridges";

import { access } from "./access";

/** The caller as the server sees it. Once per request. */
export const whoAmI = cache(async (): Promise<Who> => {
  const a = await access();
  return a.ok ? { userId: a.me.id, workspaceId: DEFAULT_WORKSPACE_ID, role: a.me.role } : { userId: null, workspaceId: null, role: null };
});

/** The current workspace id, or null when nobody is signed in. */
export const currentWorkspace = async (): Promise<string | null> => (await whoAmI()).workspaceId;

/** The current workspace id; throws RefusedError("signed-out") when nobody is signed in. */
export async function currentWorkspaceId(): Promise<string> {
  const id = await currentWorkspace();
  if (!id) throw new RefusedError("signed-out");
  return id;
}
