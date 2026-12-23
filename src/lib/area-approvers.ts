import type { AppArea } from "@/lib/access";

/**
 * Slice CR.4 (money review M1): a role edit that hides People or Settings can leave a waiting
 * bank change with nobody who could approve it. The Team page warns (it doesn't block: owners
 * always see every part, so an owner can still approve unless they asked for the change).
 */

/** A bank change waiting for a second person. */
export interface WaitingBankApproval {
  /** People: a worker's bank details. Settings: the company's own account. */
  area: Extract<AppArea, "people" | "settings">;
  /** Who asked for it: they can't approve it themselves. */
  requestedBy: string | null;
  /** The worker's own manager account, if any: they can't approve their own details. */
  workerUserId?: string | null;
}

/** A manager who might approve it. */
export interface ApproverCandidate {
  userId: string;
  customRoleId: string | null;
  packs: readonly string[];
  /** An owner has confirmed their HR or Finance (CR.2); owners and super admins always count. */
  confirmed: boolean;
  /** The custom role's areas; null for the built-in roles, which show every part. */
  areas: readonly string[] | null;
}

const APPROVER_PACKS: Record<WaitingBankApproval["area"], readonly string[]> = {
  people: ["owner", "super_admin", "hr", "finance"],
  settings: ["owner", "super_admin", "finance"],
};

function approves(member: ApproverCandidate, area: WaitingBankApproval["area"]): boolean {
  if (member.packs.includes("owner") || member.packs.includes("super_admin")) return true;
  return member.confirmed && member.packs.some((p) => APPROVER_PACKS[area].includes(p));
}

/**
 * Who is left for HR's decision on leave, the last one a request needs, if the role `customRoleId`
 * hides Leave (owner, 23 Dec 2026: such a role decides only its own team's). Null when someone else
 * who isn't an owner or super admin decides; else how many of those there are, so the form can say
 * so. It never blocks: an owner always sees Leave.
 */
export function ownersLeftForLeave(
  customRoleId: string,
  members: readonly ApproverCandidate[],
): number | null {
  const left = members.filter(
    (m) =>
      m.customRoleId !== customRoleId &&
      m.packs.some((p) => ["owner", "super_admin", "admin", "hr"].includes(p)) &&
      (m.areas === null || m.areas.includes("leave")),
  );
  const tops = left.filter((m) => m.packs.includes("owner") || m.packs.includes("super_admin"));
  return tops.length === left.length ? tops.length : null;
}

/**
 * How many waiting approvals in `area` would have nobody left to approve them if the role
 * `customRoleId` hid that area.
 */
export function approvalsLeftWithoutApprover(
  customRoleId: string,
  area: WaitingBankApproval["area"],
  waiting: readonly WaitingBankApproval[],
  members: readonly ApproverCandidate[],
): number {
  let stranded = 0;
  for (const item of waiting) {
    if (item.area !== area) continue;
    const someone = members.some(
      (m) =>
        m.customRoleId !== customRoleId &&
        m.userId !== item.requestedBy &&
        m.userId !== item.workerUserId &&
        approves(m, area) &&
        (m.areas === null || m.areas.includes(area)),
    );
    if (!someone) stranded += 1;
  }
  return stranded;
}
