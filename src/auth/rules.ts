/** What a user ID and a password look like. No imports: the forms and the server read the same rules. */
export const USER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;
export const USER_ID_HINT = "2 to 32 letters, digits, dots, dashes or underscores.";
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const PASSWORD_HINT = `At least ${PASSWORD_MIN} characters.`;

/** Why this user ID or password cannot be used, or null. */
export function refuseUserId(v: unknown): string | null {
  return typeof v === "string" && USER_ID.test(v) ? null : `User ID: ${USER_ID_HINT}`;
}
export function refusePassword(v: unknown): string | null {
  if (typeof v !== "string" || v.length < PASSWORD_MIN) return `Password: ${PASSWORD_HINT.toLowerCase()}`;
  return v.length > PASSWORD_MAX ? `Password: at most ${PASSWORD_MAX} characters.` : null;
}

/** better-auth wants an address for every account. This app sends no mail, so it gets one that can never exist. */
export const placeholderEmail = (userId: string) => `${userId.toLowerCase()}@users.invalid`;
