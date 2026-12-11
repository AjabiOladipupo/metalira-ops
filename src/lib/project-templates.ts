import { shiftDate, type TaskPriority } from "@/lib/project-tasks";

/**
 * Sector templates (slice 8.1, docs/PHASE_8.md "What 8.1 built"): a starting set of phases,
 * tasks and checklists a project runner adds to a project in one go. Everything they add is an
 * ordinary phase, task or checklist item, edited, moved or cancelled like any other; nothing has
 * an assignee or an amount. Dates come from the project's start date when it has one (each task's
 * `days` are its start and deadline in days from that date); with no start date the tasks have
 * no dates. The database checks every row again (apply_project_template).
 *
 * The wording is general practice, not a legal or regulatory checklist: the company edits it to
 * its own.
 */

export interface TemplateTask {
  title: string;
  priority?: TaskPriority;
  /** [start, deadline] in days from the project's start date. */
  days?: readonly [number, number];
  checklist?: readonly string[];
}

export interface TemplatePhase {
  name: string;
  tasks: readonly TemplateTask[];
}

export interface ProjectTemplate {
  key: string;
  label: string;
  description: string;
  phases: readonly TemplatePhase[];
}

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    key: "cleaning_mobilisation",
    label: "Cleaning contract mobilisation",
    description: "Start a new cleaning contract: survey, staff, supplies and the first weeks.",
    phases: [
      {
        name: "Site survey",
        tasks: [
          {
            title: "Walk the site with the client",
            priority: "high",
            days: [0, 2],
            checklist: [
              "Areas and floor types",
              "Opening hours and access",
              "Client contact on site",
            ],
          },
          { title: "Agree the cleaning schedule", days: [2, 5] },
          { title: "List equipment and consumables needed", days: [2, 5] },
        ],
      },
      {
        name: "Staffing",
        tasks: [
          { title: "Pick the cleaners and a supervisor", priority: "high", days: [5, 10] },
          { title: "Issue uniforms and ID cards", days: [8, 12] },
          {
            title: "Induction and safety briefing",
            days: [10, 13],
            checklist: [
              "Chemical handling",
              "Fire exits and assembly point",
              "Reporting incidents",
            ],
          },
        ],
      },
      {
        name: "Supplies",
        tasks: [
          { title: "Issue equipment and consumables to the site store", days: [8, 13] },
          { title: "Set the restock day", days: [12, 14] },
        ],
      },
      {
        name: "Go live",
        tasks: [
          { title: "Publish the first roster", priority: "high", days: [12, 14] },
          { title: "First-week quality check with the client", days: [14, 21] },
          { title: "Close out snags from the first month", days: [21, 35] },
        ],
      },
    ],
  },
  {
    key: "security_site_setup",
    label: "Security site setup",
    description: "Set up guarding at a new site: survey, posts, guards and patrols.",
    phases: [
      {
        name: "Assessment",
        tasks: [
          {
            title: "Security survey of the site",
            priority: "high",
            days: [0, 3],
            checklist: ["Entry and exit points", "Lighting", "Blind spots", "Emergency contacts"],
          },
          { title: "Agree posts and hours with the client", days: [3, 6] },
        ],
      },
      {
        name: "Deployment",
        tasks: [
          { title: "Pick guards and a supervisor", priority: "high", days: [5, 10] },
          { title: "Check guard certificates and licences", days: [5, 10] },
          { title: "Issue uniforms, torches and radios", days: [8, 12] },
          { title: "Brief the guards on site orders", days: [10, 12] },
        ],
      },
      {
        name: "Patrols",
        tasks: [
          { title: "Place the patrol checkpoints", days: [10, 13] },
          { title: "Set the patrol rounds", days: [12, 14] },
        ],
      },
      {
        name: "Handover",
        tasks: [
          { title: "Publish the first roster", priority: "high", days: [12, 14] },
          { title: "First-week review with the client", days: [14, 21] },
        ],
      },
    ],
  },
  {
    key: "office_move",
    label: "Office move",
    description: "Move the company's own office: plan, pack, move and settle in.",
    phases: [
      {
        name: "Plan",
        tasks: [
          { title: "Agree the move date and budget owner", priority: "high", days: [0, 3] },
          { title: "Get quotes from movers", days: [3, 10] },
          { title: "Plan the new seating", days: [3, 14] },
          { title: "Tell staff, clients and suppliers the new address", days: [10, 20] },
        ],
      },
      {
        name: "Prepare the new office",
        tasks: [
          { title: "Internet, power backup and phones", priority: "high", days: [10, 25] },
          { title: "Furniture and fittings", days: [10, 25] },
          { title: "Keys and access control", days: [20, 27] },
        ],
      },
      {
        name: "Move",
        tasks: [
          {
            title: "Pack and label",
            days: [25, 28],
            checklist: ["Files and records", "Computers and cables", "Kitchen and stores"],
          },
          { title: "Move day", priority: "urgent", days: [28, 28] },
          { title: "Hand back the old office", days: [28, 35] },
        ],
      },
      {
        name: "Settle in",
        tasks: [
          { title: "Fix snags in the new office", days: [28, 42] },
          { title: "Update the address on invoices and letterheads", days: [28, 30] },
        ],
      },
    ],
  },
  {
    key: "digital_delivery",
    label: "Digital delivery",
    description: "Deliver a digital piece of work: discovery, build, test and launch.",
    phases: [
      {
        name: "Discovery",
        tasks: [
          { title: "Kick-off with the client", priority: "high", days: [0, 2] },
          { title: "Write down what is in and out of scope", days: [2, 7] },
          { title: "Agree the acceptance criteria", days: [5, 10] },
        ],
      },
      {
        name: "Design",
        tasks: [
          { title: "First designs", days: [7, 17] },
          { title: "Client review of the designs", days: [17, 21] },
        ],
      },
      {
        name: "Build",
        tasks: [
          { title: "Build the first release", priority: "high", days: [21, 42] },
          { title: "Weekly progress update to the client", priority: "low", days: [21, 42] },
        ],
      },
      {
        name: "Test and launch",
        tasks: [
          {
            title: "Test against the acceptance criteria",
            days: [42, 49],
            checklist: [
              "Every criterion checked",
              "Issues fixed or agreed",
              "Client sign-off asked",
            ],
          },
          { title: "Launch", priority: "urgent", days: [49, 50] },
          { title: "Handover and training", days: [50, 56] },
        ],
      },
    ],
  },
];

export function findTemplate(key: string): ProjectTemplate | undefined {
  return PROJECT_TEMPLATES.find((t) => t.key === key);
}

export interface TemplatePlanTask {
  title: string;
  priority: TaskPriority;
  start_date: string | null;
  due_date: string | null;
  checklist: string[];
}

export interface TemplatePlanPhase {
  name: string;
  tasks: TemplatePlanTask[];
}

/**
 * The plan apply_project_template takes: the template's phases and tasks, dated from the
 * project's start date when it has one.
 */
export function planFromTemplate(
  template: ProjectTemplate,
  startDate: string | null,
): TemplatePlanPhase[] {
  return template.phases.map((phase) => ({
    name: phase.name,
    tasks: phase.tasks.map((task) => ({
      title: task.title,
      priority: task.priority ?? "normal",
      start_date: startDate && task.days ? shiftDate(startDate, task.days[0]) : null,
      due_date: startDate && task.days ? shiftDate(startDate, task.days[1]) : null,
      checklist: [...(task.checklist ?? [])],
    })),
  }));
}
