/** Plain wording for the sign-in service's errors. Unknown ones get a generic line. */
export function authErrorMessage(err: unknown): string {
  const e = (err ?? {}) as { message?: string; code?: string; status?: number; name?: string };
  const code = e.code || "";
  const msg = (e.message || "").toLowerCase();
  if (code === "invalid_credentials" || msg.includes("invalid login credentials")) return "Wrong email or password.";
  if (code === "email_not_confirmed" || msg.includes("email not confirmed")) return "Confirm your email first. The link is in the message we sent you.";
  if (code === "user_already_exists" || msg.includes("already registered")) return "That email already has an account. Sign in instead.";
  if (code === "same_password" || msg.includes("different from the old")) return "Choose a password different from your current one.";
  if (code === "weak_password" || msg.includes("password should") || msg.includes("weak")) return "That password is too weak. Use at least 8 characters and avoid common passwords.";
  if (code === "email_address_invalid" || msg.includes("validate email")) return "That email address does not look right.";
  if (e.status === 429 || code.startsWith("over_") || msg.includes("rate limit") || msg.includes("for security purposes")) return "Too many attempts. Wait a minute and try again.";
  if (msg.includes("session missing") || code === "session_not_found") return "Your reset link has expired. Request a new one.";
  if (e.name === "AuthRetryableFetchError" || msg.includes("fetch") || msg.includes("network") || (e.status ?? 0) >= 500) return "Could not reach the sign-in service. Check your connection and try again.";
  return "Something went wrong. Please try again.";
}
