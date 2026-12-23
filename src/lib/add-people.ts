/**
 * The ways to bring people in, in one "Add or invite" menu on People (slice 13.5). Pure: which ways
 * a viewer is offered, with one plain line each on when to use it. {braces} take the company's words
 * (src/lib/words.ts). Every page checks the role again.
 */
export type AddPeopleWay = "one" | "import" | "onboard" | "details" | "app" | "manager";

const WAYS: Record<AddPeopleWay, { label: string; when: string; href: string }> = {
  one: {
    label: "Add one person",
    when: "You type in their name, job and pay.",
    href: "/app/people/new",
  },
  import: {
    label: "Import a list",
    when: "You have your people in Excel or a CSV file.",
    href: "/app/people/import",
  },
  onboard: {
    label: "Onboard someone new",
    when: "They aren't on the list yet. They fill in their own details by link, and you check them.",
    href: "/app/people/onboarding",
  },
  details: {
    label: "Ask for missing details",
    when: "They are on the list, but you need their bank account, NIN or next of kin. Answers to check are here too.",
    href: "/app/people/details",
  },
  app: {
    label: "Invite to the worker app",
    when: "They are on the list and will use the app on their phone.",
    href: "/app/people/invites",
  },
  manager: {
    label: "Invite a manager",
    when: "Someone who runs things with you, such as HR, finance or a line manager.",
    href: "/app/settings/team",
  },
};

export interface AddPeopleCan {
  canEdit: boolean;
  canImport: boolean;
  canInvite: boolean;
  canOnboard: boolean;
  canDetails: boolean;
  canInviteManagers: boolean;
}

export function addPeopleWays(can: AddPeopleCan) {
  const offered: Record<AddPeopleWay, boolean> = {
    one: can.canEdit,
    import: can.canEdit && can.canImport,
    onboard: can.canOnboard,
    details: can.canDetails,
    app: can.canInvite,
    manager: can.canInviteManagers,
  };
  return (Object.keys(WAYS) as AddPeopleWay[])
    .filter((way) => offered[way])
    .map((way) => ({ way, ...WAYS[way] }));
}
