import Dexie, { type EntityTable } from "dexie";

import type { IdCardFace } from "@/lib/id-cards";

import type { QueueOwner } from "./types";

/**
 * The last ID card this phone showed, so it opens with no network (docs/ID_CARDS.md "The card on
 * the phone"). One database for each employee and company, as the punch queue has, so nobody sees
 * the last person's card on a shared phone; it goes at sign-out, when somebody else signs in, and
 * when the server says the card has stopped.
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

/** The saved card, unless its last day has passed. */
export async function savedIdCard(owner: QueueOwner, today: string): Promise<SavedIdCard | null> {
  if (!(await Dexie.exists(nameOf(owner)))) return null;
  const card = await withDb(owner, (db) => db.cards.get("card"));
  return card && card.validUntil >= today ? card : null;
}

export async function forgetIdCard(owner: QueueOwner): Promise<void> {
  await Dexie.delete(nameOf(owner));
}

/** Everyone's but this person's. */
export async function forgetOtherIdCards(owner: QueueOwner): Promise<void> {
  const keep = nameOf(owner);
  for (const name of await Dexie.getDatabaseNames()) {
    if (name.startsWith(`${PREFIX}:`) && name !== keep) await Dexie.delete(name);
  }
}
