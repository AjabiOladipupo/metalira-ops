import type { SetupIndustry } from "./answers";

/**
 * Starter kits (slice 11.6, docs/PHASE_11.md "11.6"; charity, shop and factory in slice 12.8,
 * docs/PHASE_12.md "12.8"): one example setup per kind of organisation, as guidance only. The first-day answers store the industry; Home's checklist then offers the
 * matching one-page guide. A kit never writes a row: the schema has no company-level template for
 * posts, shifts, patrol rounds or task checklists (a post needs a client's contract and a site), and
 * the two company-level lists that do exist (cost categories, stock items) already have their own
 * "Add the suggested ..." buttons and sit on screens Simple mode hides. A kit never carries a rate,
 * a pay figure, a tax setting or any rule of law: the guides say where the company enters its own.
 *
 * The named examples below are what the Markdown guides under content/help/ print;
 * tests/unit/setup/starter-kits.test.ts checks every line is in its guide, so the two stay in step.
 */

/** A kit exists for these kinds; an office and Other have none (set-up-your-company.md says so). */
export type StarterKitIndustry = Exclude<SetupIndustry, "office" | "other">;

/** One post, on a contract's Headcount tab or at the company's own premises, as its form takes it. */
export interface KitPostExample {
  /** The "Post" field. */
  post: string;
  /** The "Role" field; a post at the company's own premises has none. */
  role?: string;
  /** The days to tick, where the guide names them. */
  days?: string;
  /** "Starts", 24-hour. */
  starts: string;
  /** "Ends", 24-hour; at or before the start means the next day. */
  ends: string;
  /** The "People" field. */
  people: number;
}

export interface KitSiteExample {
  /** An invented site name, shown as an example only. */
  site: string;
  posts: readonly KitPostExample[];
}

export interface StarterKit {
  industry: StarterKitIndustry;
  /** The help page, `content/help/<guideSlug>.md`. */
  guideSlug: string;
  /** The guide's title, as the card shows it. */
  title: string;
  /** What the card says it is, one plain sentence. */
  summary: string;
  sites: readonly KitSiteExample[];
  /** Other named examples the guide prints (checkpoints, rooms, rounds), as text. */
  extras: readonly string[];
}

export const STARTER_KITS: Readonly<Record<StarterKitIndustry, StarterKit>> = {
  security: {
    industry: "security",
    guideSlug: "set-up-a-security-company",
    title: "Set up a security company",
    summary: "An example guard post with a day and a night shift, and three patrol checkpoints.",
    sites: [
      {
        site: "Apapa Warehouse",
        posts: [
          {
            post: "Gate A day",
            role: "Security guard",
            starts: "07:00",
            ends: "19:00",
            people: 2,
          },
          {
            post: "Gate A night",
            role: "Security guard",
            starts: "19:00",
            ends: "07:00",
            people: 2,
          },
        ],
      },
    ],
    extras: ["Main gate", "Generator house", "Back fence"],
  },
  cleaning: {
    industry: "cleaning",
    guideSlug: "set-up-a-cleaning-company",
    title: "Set up a cleaning company",
    summary: "An example office block with a morning and an evening team, and a room checklist.",
    sites: [
      {
        site: "Ikoyi Office Block",
        posts: [
          {
            post: "Floors morning",
            role: "Cleaner",
            starts: "06:00",
            ends: "14:00",
            people: 3,
          },
          {
            post: "Washrooms evening",
            role: "Cleaner",
            starts: "14:00",
            ends: "22:00",
            people: 2,
          },
        ],
      },
    ],
    extras: ["Reception and lobby", "Washrooms", "Kitchenette", "Meeting rooms"],
  },
  facility: {
    industry: "facility",
    guideSlug: "set-up-a-facility-management-company",
    title: "Set up a facility management company",
    summary:
      "An example estate with a security post, a cleaning team and a maintenance visit, side by side.",
    sites: [
      {
        site: "Lekki Gardens Estate",
        posts: [
          {
            post: "Main gate day",
            role: "Security guard",
            starts: "07:00",
            ends: "19:00",
            people: 2,
          },
          {
            post: "Common areas morning",
            role: "Cleaner",
            starts: "06:00",
            ends: "14:00",
            people: 2,
          },
          {
            post: "Generator and plant check",
            role: "Technician",
            starts: "08:00",
            ends: "16:00",
            people: 1,
          },
        ],
      },
    ],
    extras: ["Generator house", "Water pump room", "Estate perimeter"],
  },
  charity: {
    industry: "charity",
    guideSlug: "set-up-a-charity",
    title: "Set up a charity or NGO",
    summary:
      "An example centre with a front desk and a Saturday food post, and volunteers you don't pay here.",
    sites: [
      {
        site: "Surulere centre",
        posts: [
          {
            post: "Front desk",
            days: "Monday to Friday",
            starts: "09:00",
            ends: "17:00",
            people: 1,
          },
          { post: "Food parcels", days: "Saturday", starts: "10:00", ends: "14:00", people: 3 },
        ],
      },
    ],
    extras: ["Programmes", "Food support", "Admin"],
  },
  retail: {
    industry: "retail",
    guideSlug: "set-up-a-shop",
    title: "Set up a shop",
    summary: "An example shop with a morning and an afternoon till, open six days a week.",
    sites: [
      {
        site: "Abeokuta branch",
        posts: [
          {
            post: "Till morning",
            days: "Monday to Saturday",
            starts: "08:00",
            ends: "14:00",
            people: 2,
          },
          {
            post: "Till afternoon",
            days: "Monday to Saturday",
            starts: "14:00",
            ends: "20:00",
            people: 2,
          },
          {
            post: "Stock room",
            days: "Monday to Friday",
            starts: "09:00",
            ends: "17:00",
            people: 1,
          },
        ],
      },
    ],
    extras: ["Sales", "Stock"],
  },
  factory: {
    industry: "factory",
    guideSlug: "set-up-a-factory",
    title: "Set up a factory",
    summary:
      "An example plant with three shifts on a packing line, and an accounts team that doesn't clock in.",
    sites: [
      {
        site: "Sagamu plant",
        posts: [
          {
            post: "Packing line morning",
            days: "Monday to Saturday",
            starts: "06:00",
            ends: "14:00",
            people: 6,
          },
          {
            post: "Packing line afternoon",
            days: "Monday to Saturday",
            starts: "14:00",
            ends: "22:00",
            people: 6,
          },
          {
            post: "Packing line night",
            days: "Monday to Friday",
            starts: "22:00",
            ends: "06:00",
            people: 4,
          },
          {
            post: "Store keeper",
            days: "Monday to Friday",
            starts: "08:00",
            ends: "16:00",
            people: 1,
          },
        ],
      },
    ],
    extras: ["Production", "Packing", "Accounts"],
  },
};

/** The kit for an industry answer, or null for every other kind and anything unknown. */
export function starterKitFor(industry: string | null | undefined): StarterKit | null {
  return industry && Object.hasOwn(STARTER_KITS, industry)
    ? STARTER_KITS[industry as StarterKitIndustry]
    : null;
}

/** The guide card Home's checklist shows, or nothing. */
export interface StarterGuide {
  title: string;
  summary: string;
  href: string;
}

/** The example-setup card for an industry: a link to its one-page guide in Help, or null. */
export function starterGuideFor(industry: string | null | undefined): StarterGuide | null {
  const kit = starterKitFor(industry);
  if (!kit) return null;
  return { title: kit.title, summary: kit.summary, href: `/app/help/${kit.guideSlug}` };
}
