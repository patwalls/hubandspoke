import { WAITING_STATUSES } from "./waiting";

/**
 * Who holds a post's next step, said beside its status chip on the post page
 * ("3d · with Kate") — post-says-where-it-stands M2.
 *
 * Readers open the post page to learn whether a hand-off moved and whose turn
 * it is. Only said when ONE person is clear, never a guess:
 *   - Assigned → the post's editor (the field on the post).
 *   - Review / Ready To Publish → the person who moves this brand's posts out
 *     of that status: at least MIN_MOVES moves in 30 days and at least
 *     CLEAR_SHARE of them. On every brand one person does nearly all of it.
 * Anything else (finished, backlog, a shared or unknown step) says nothing.
 */

export const CLEAR_SHARE = 0.8;
export const MIN_MOVES = 3;

export interface HolderPerson {
  id: string;
  name: string | null;
}

/** People who moved this brand's posts out of a status, with counts. */
export interface StatusMover extends HolderPerson {
  n: number;
}

export interface StatusHolder {
  /** The status this holder was worked out for. */
  status: string;
  /** Their user id (the page drops an Assigned holder once the editor changes). */
  personId: string;
  /** "Kate" or "you". */
  label: string;
  isYou: boolean;
  /** The tooltip line saying why this person. */
  title: string;
}

function firstName(name: string | null): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

export function pickStatusHolder({
  status,
  editor,
  movers,
  viewerId,
}: {
  status: string | null | undefined;
  editor: HolderPerson | null | undefined;
  movers: StatusMover[];
  viewerId: string | null | undefined;
}): StatusHolder | null {
  if (!status) return null;
  let person: HolderPerson | null = null;
  let why = "";
  if (status === "Assigned") {
    if (editor) {
      person = editor;
      why = "the editor on this post";
    }
  } else if (WAITING_STATUSES.has(status)) {
    const total = movers.reduce((s, m) => s + m.n, 0);
    const top = [...movers].sort((a, b) => b.n - a.n)[0];
    if (top && top.n >= MIN_MOVES && top.n / total >= CLEAR_SHARE) {
      person = top;
      why = `moved ${top.n} of ${total} of this brand's ${status} posts on in 30 days`;
    }
  }
  if (!person) return null;
  const first = firstName(person.name);
  if (!first) return null;
  const isYou = !!viewerId && person.id === viewerId;
  return {
    status,
    personId: person.id,
    label: isYou ? "you" : first,
    isYou,
    title: `With ${isYou ? "you" : first}: ${why}`,
  };
}
