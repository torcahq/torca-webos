/**
 * Accounts: better-auth with a user ID and a password. Nobody can sign up: the first account is made on /setup with
 * the code from the server log, and an admin adds the rest (Settings → Users).
 *
 * There is no public auth API: the app calls `auth().api` from its Server Actions only (src/app/account-actions.ts,
 * src/app/settings/users/actions.ts), which check who is asking and limit the tries. The app sends no mail.
 */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { admin, username } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";

import { db } from "@/db/client";
import { accounts, sessions, users, verifications } from "@/db/schema";

import { appUrl, secureCookies } from "./address";
import { PASSWORD_MIN, USER_ID } from "./rules";

const make = () => {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set: start the app with `npm start`, which makes one");
  return betterAuth({
    appName: "torca",
    baseURL: appUrl(),
    secret,
    telemetry: { enabled: false },
    database: drizzleAdapter(db(), { provider: "pg", schema: { user: users, session: sessions, account: accounts, verification: verifications } }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: PASSWORD_MIN },
    session: { expiresIn: 30 * 86_400, updateAge: 86_400 },
    advanced: { cookiePrefix: "torca", useSecureCookies: secureCookies() },
    plugins: [
      username({ usernameValidator: (v) => USER_ID.test(v), minUsernameLength: 2, maxUsernameLength: 32 }),
      admin({ defaultRole: "member", adminRoles: ["admin"], roles: { admin: adminAc, member: userAc } }),
      nextCookies(), // last: it writes the cookies the others set
    ],
  });
};

let made: ReturnType<typeof make> | undefined;
/** Made on first use, so a build needs neither a database nor a secret. */
export const auth = () => (made ??= make());
