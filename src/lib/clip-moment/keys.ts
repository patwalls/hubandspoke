/**
 * Keys in the queue's "watch the moment" preview (watch-the-moment M3):
 * triage the clip queue the way Linear triages an inbox, without the mouse.
 *
 *   ↓ / J  the next idea's moment     ↑ / K  the previous one
 *   Enter  open this idea in the editor
 *
 * Keys typed with a modifier are left alone (browser and OS shortcuts), and
 * Enter on a focused button or link stays that control's own click.
 */
export type MomentKeyAction = "next" | "prev" | "open";

export function momentKey(e: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  /** Tag name of the focused element the key came from. */
  targetTag?: string | null;
}): MomentKeyAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const tag = (e.targetTag ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return null;
  switch (e.key) {
    case "ArrowDown":
    case "j":
    case "J":
      return "next";
    case "ArrowUp":
    case "k":
    case "K":
      return "prev";
    case "Enter":
      return tag === "BUTTON" || tag === "A" ? null : "open";
    default:
      return null;
  }
}
