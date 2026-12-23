import Dexie, { type EntityTable } from "dexie";

import { checkedLately, type IdCardFace } from "@/lib/id-cards";

import type { QueueOwner } from "./types";

/**
 * The last ID card this phone showed, so it opens with no network (docs/ID_CARDS.md "The card on
 * the phone"). One database for each employee and company, as the punch queue has, so nobody sees
 * the last person's card on a shared phone; it goes at sign-out, when somebody else signs in, when the
 * app finds nobody signed in, and when the server says the card has stopped. It is shown for a day
 * after the server last checked it.
 */

const PREFIX = "metalira-id-card";

export interface SavedIdCard {
  id: "card";
  face: IdCardFace;
  /** The last day it works, YYYY-MM-DD. */
  validUntil: string;
  checkedAt: string;
  timeZone: string;
}

class IdCardDb extends Dexie {
  cards!: EntityTable<SavedIdCard, "id">;
  constructor(name: string) {
    super(name);
    this.version(1).stores({ cards: "id" });
  }
}

const nameOf = (owner: QueueOwner) =>
  `${PREFIX}:${owner.organisationId.toLowerCase()}:${owner.workerId.toLowerCase()}`;

async function withDb<T>(owner: QueueOwner, work: (db: IdCardDb) => Promise<T>): Promise<T> {
  const db = new IdCardDb(nameOf(owner));
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

export async function saveIdCard(owner: QueueOwner, card: Omit<SavedIdCard, "id">): Promise<void> {
  await withDb(owner, (db) => db.cards.put({ id: "card", ...card }));
}

/**
 * The saved card, while it was checked in the last day and its own last day hasn't passed. One that
 * is too old is deleted, not only hidden: it holds a picture and a working code.
 */
export async function savedIdCard(
  owner: QueueOwner,
  today: string,
  now = Date.now(),
): Promise<SavedIdCard | null> {
  // By name only: Dexie.exists opens one that isn't there and then deletes it, and with it a card being
  // saved at that moment.
  if (!(await Dexie.getDatabaseNames()).includes(nameOf(owner))) return null;
  const card = await withDb(owner, (db) => db.cards.get("card"));
  if (card && card.validUntil >= today && checkedLately(card.checkedAt, now)) return card;
  await forgetIdCard(owner);
  return null;
}

export async function forgetIdCard(owner: QueueOwner): Promise<void> {
  await Dexie.delete(nameOf(owner));
}

/** Everyone's but this person's; with nobody signed in, everyone's. */
export async function forgetOtherIdCards(owner: QueueOwner | null): Promise<void> {
  const keep = owner ? nameOf(owner) : null;
  for (const name of await Dexie.getDatabaseNames()) {
    if (name.startsWith(`${PREFIX}:`) && name !== keep) await Dexie.delete(name);
  }
}
