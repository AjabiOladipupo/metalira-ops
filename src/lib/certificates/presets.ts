/**
 * Starter lists of certificate types per sector (slice L2.16). A product starting point, not a
 * legal list: each company edits, archives and adds its own on Settings > Certificates. Where a
 * type depends on Nigerian law or practice, the sources and the "confirm with an adviser" note are
 * in docs/RULES_NIGERIA.md "Certificates and licences presets"; the three security options there
 * are presets A, B and C below, for the owner to keep one after testing. The lists for charities,
 * shops and factories (slice 12.8) are the company's own choice and say nothing about the law; the
 * database has no sector for them, so their types are kept under Other.
 */

export const CERTIFICATE_SECTORS = [
  "security",
  "healthcare",
  "transport",
  "oil_gas",
  "facility",
  "other",
] as const;
export type CertificateSector = (typeof CERTIFICATE_SECTORS)[number];

export const SECTOR_LABELS: Record<CertificateSector, string> = {
  security: "Security",
  healthcare: "Healthcare",
  transport: "Drivers and logistics",
  oil_gas: "Oil and gas",
  facility: "Cleaning and facilities",
  other: "Other",
};

export interface PresetType {
  name: string;
  needsNumber: boolean;
  needsFile: boolean;
  warnDays: number;
  /** Post roles the preset suggests (matched without case to posts' roles). */
  roles: readonly string[];
}

export interface CertificatePreset {
  id: string;
  sector: CertificateSector;
  title: string;
  /** One line on what it is and where it comes from. */
  note: string;
  types: readonly PresetType[];
}

/** Confirm with an adviser: see docs/RULES_NIGERIA.md "Certificates and licences presets". */
export const CERTIFICATE_PRESETS: readonly CertificatePreset[] = [
  {
    id: "security_a",
    sector: "security",
    title: "Security A: NSCDC-accredited guard training",
    note: "Each guard's training certificate from an NSCDC college or accredited centre, renewed yearly by company policy.",
    types: [
      {
        name: "Guard training certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Guard", "Security guard"],
      },
      {
        name: "Supervisor training certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Supervisor"],
      },
    ],
  },
  {
    id: "security_b",
    sector: "security",
    title: "Security B: training once, no renewal",
    note: "The guard training certificate kept on file with no expiry date; only the company's own licence is renewed.",
    types: [
      {
        name: "Guard training certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Guard", "Security guard"],
      },
    ],
  },
  {
    id: "security_c",
    sector: "security",
    title: "Security C: training and a yearly background check",
    note: "Guard training plus a police character certificate (background check) renewed every year.",
    types: [
      {
        name: "Guard training certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Guard", "Security guard"],
      },
      {
        name: "Police character certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 45,
        roles: ["Guard", "Security guard", "Supervisor"],
      },
    ],
  },
  {
    id: "healthcare",
    sector: "healthcare",
    title: "Healthcare",
    note: "Nursing and Midwifery Council practising licence, and basic life support training.",
    types: [
      {
        name: "Nursing practising licence",
        needsNumber: true,
        needsFile: true,
        warnDays: 60,
        roles: ["Nurse"],
      },
      {
        name: "Basic life support (BLS)",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: ["Nurse", "Care assistant"],
      },
    ],
  },
  {
    id: "transport",
    sector: "transport",
    title: "Drivers and logistics",
    note: "FRSC driver's licence, and defensive driving training where clients ask for it.",
    types: [
      {
        name: "Driver's licence",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Driver"],
      },
      {
        name: "Defensive driving certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: ["Driver"],
      },
    ],
  },
  {
    id: "oil_gas",
    sector: "oil_gas",
    title: "Oil and gas",
    note: "Offshore safety training (BOSIET, then FOET) and a medical fitness certificate.",
    types: [
      {
        name: "Offshore safety training (BOSIET/FOET)",
        needsNumber: true,
        needsFile: true,
        warnDays: 60,
        roles: [],
      },
      {
        name: "Offshore medical certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
    ],
  },
  {
    id: "facility",
    sector: "facility",
    title: "Cleaning and facilities",
    note: "Food handler's medical certificate for kitchen and canteen work, and first aid.",
    types: [
      {
        name: "Food handler's medical certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: ["Cleaner", "Kitchen assistant"],
      },
      {
        name: "First aid certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
    ],
  },
  {
    id: "charity",
    sector: "other",
    title: "Charity or NGO",
    note: "Safeguarding training, first aid, and a driver's licence for people who drive for you. Your own choice of what to track.",
    types: [
      {
        name: "Safeguarding training",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
      {
        name: "First aid certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
      {
        name: "Driver's licence",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Driver"],
      },
    ],
  },
  {
    id: "retail",
    sector: "other",
    title: "Shop or retail",
    note: "Fire safety and first aid training, and a food handler's medical certificate if you prepare food. Your own choice of what to track.",
    types: [
      {
        name: "Fire safety training",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
      {
        name: "First aid certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
      {
        name: "Food handler's medical certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: ["Kitchen assistant"],
      },
    ],
  },
  {
    id: "factory",
    sector: "other",
    title: "Factory",
    note: "Safety induction, forklift operator, fire safety and first aid training. Your own choice of what to track.",
    types: [
      {
        name: "Safety induction",
        needsNumber: false,
        needsFile: false,
        warnDays: 30,
        roles: [],
      },
      {
        name: "Forklift operator certificate",
        needsNumber: true,
        needsFile: true,
        warnDays: 30,
        roles: ["Forklift operator"],
      },
      {
        name: "Fire safety training",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
      {
        name: "First aid certificate",
        needsNumber: false,
        needsFile: true,
        warnDays: 30,
        roles: [],
      },
    ],
  },
];

/** The lists for a kind of organisation (`organisations.industry`), the first ones it is shown. */
const PRESETS_FOR: Readonly<Record<string, readonly string[]>> = {
  charity: ["charity"],
  retail: ["retail"],
  factory: ["factory"],
  cleaning: ["facility"],
  logistics: ["transport"],
};

/** Every list, the company's own kind first (slice 12.8). */
export function presetsFor(industry: string | null | undefined): CertificatePreset[] {
  const own = PRESETS_FOR[industry ?? ""] ?? [];
  return [
    ...CERTIFICATE_PRESETS.filter((p) => own.includes(p.id)),
    ...CERTIFICATE_PRESETS.filter((p) => !own.includes(p.id)),
  ];
}

export function findPreset(id: string): CertificatePreset | undefined {
  return CERTIFICATE_PRESETS.find((p) => p.id === id);
}

/**
 * Who sets up types and requirements and adds, removes and reminds about anyone's certificates:
 * owner, super admin, admin, HR and ops managers (the database's writers). Line managers read
 * their reportees' on the person page; a worker adds their own in the app.
 */
export const CERTIFICATE_EDITORS = ["owner", "super_admin", "admin", "hr", "ops_manager"] as const;
/** Who reads a reportee's certificates: the editors and line managers. */
export const CERTIFICATE_READERS = [...CERTIFICATE_EDITORS, "line_manager"] as const;

/** The private bucket (migration 20261205213000). */
export const CERTIFICATES_BUCKET = "certificates";
