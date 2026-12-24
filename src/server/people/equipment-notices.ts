import "server-only";

import { emailWorkerNotice } from "@/server/workforce/notify";

import type { EquipmentNotice } from "./equipment";

/**
 * The email after a hand-over (slice 2.4), when the person has an address. The database already added the
 * inbox item. The email says something is waiting in the app and names nothing. Within the shared caps.
 */
export async function emailEquipmentGiven(n: EquipmentNotice): Promise<void> {
  try {
    await emailWorkerNotice({ organisationId: n.organisationId, workerId: n.workerId }, n.itemId, {
      kind: "equipment_given",
      title: "Your company gave you something",
      body: "Open My equipment in the app to see what it is and say you received it.",
      link: "/m/me/equipment",
    });
  } catch (error) {
    console.error("equipment.email_failed:", error instanceof Error ? error.name : "unknown");
  }
}
