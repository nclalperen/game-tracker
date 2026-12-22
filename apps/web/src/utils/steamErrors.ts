import { isMissingKeyError, MissingKeyError } from "@/state/apiKeys";
import { withoutUrlParameters } from "@/utils/redact";

/** Turn an error from a Steam call into something the user can act on. */
export function describeSteamError(error: unknown, fallback: string): string {
  const message = typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  const raw = typeof message === "string" ? message : "";
  if (isMissingKeyError(error) || /STEAM_WEB_API_KEY|missing.*api key/i.test(raw)) {
    return new MissingKeyError("steam").message;
  }
  if (/player not found/i.test(raw)) {
    return "Steam could not find that profile. Check the link, and that the profile is public.";
  }
  if (/\b(401|403)\b/.test(raw)) {
    return "Steam refused the request. Check your Steam key in Settings, and that your profile is public.";
  }
  // A game without the parts it should have breaks the code that reads it, and an error without a text has none to show.
  if (error instanceof TypeError || /^\s*(\[object \w+\]|undefined|null)\s*$/.test(raw)) {
    return "The app could not read Steam's answer. Try again in a few minutes.";
  }
  return withoutUrlParameters(raw) || fallback;
}
