/** Reads the setup code from the address fragment of the link the installer prints (`/setup#code=...`). No browser APIs: it takes the text. */

/** Only against rubbish: an operator may set any code of their own (TORCA_SETUP_CODE). */
export const CODE_MAX = 256;

/** The code in `hash` (with or without the leading #), in capitals, or null if there is none or it is rubbish. */
export function codeFromHash(hash: string): string | null {
  let value: string | null;
  try {
    value = new URLSearchParams(hash.replace(/^#/, "")).get("code");
  } catch {
    return null;
  }
  const code = value?.trim() ?? "";
  if (!code || code.length > CODE_MAX || /[\u0000-\u001f\u007f]/.test(code)) return null;
  return code.toUpperCase();
}
