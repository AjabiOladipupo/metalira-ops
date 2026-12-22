import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  ProjectsBreakdown,
  ProjectsOverview,
} from "@/app/app/projects/_components/projects-overview";
import {
  listedProjects,
  projectDashboard,
  type CompanyProjectTotals,
  type CompanyProjectWork,
  type DashboardProject,
  type ProjectWork,
} from "@/lib/project-dashboard";
import type { ProjectTools } from "@/lib/projects";
import { loadProjectTotals, loadProjectWork } from "@/server/projects/totals";

/**
 * Slice 13.13: what the page lists and says when a read fails. The money and the tasks are two
 * reads, so losing one must not hide the other (money review M1; security review L1).
 */
const ME = { membershipId: "me", memberOf: new Set<string>(), today: "2026-12-22" };
const ANY = { status: "all" as const, manager: null, client: null };

const project = (id: string, more: Partial<DashboardProject> = {}): DashboardProject => ({
  id,
  name: id,
  projectType: "internal",
  status: "active",
  targetDate: null,
  clientId: null,
  managerMembershipId: "someone",
  ...more,
});

// Mine and overdue only through their tasks: the ones that used to drop out.
const PROJECTS = [
  project("my-task"),
  project("late-task"),
  project("i-manage", { managerMembershipId: "me", targetDate: "2026-12-01" }),
  project("finished", { status: "done" }),
];

const work = (more: Partial<ProjectWork["tasks"]>): ProjectWork => ({
  targetsOffTrack: 0,
  tasks: {
    todo: 1,
    in_progress: 0,
    blocked: 0,
    done: 0,
    overdue: 0,
    nextDue: null,
    mine: false,
    ...more,
  },
});
const WORK: CompanyProjectWork = new Map([
  ["my-task", work({ mine: true })],
  ["late-task", work({ overdue: 2 })],
]);
const totals = (seen = { costs: true, materials: true, labour: true }): CompanyProjectTotals => ({
  seen,
  projects: new Map([
    [
      "my-task",
      {
        budgetKobo: 100_000n,
        budgetLines: 1,
        budgetWaiting: 0,
        costsKobo: seen.costs ? 40_000n : null,
        materialsKobo: seen.materials ? 0n : null,
        labourKobo: seen.labour ? 0n : null,
        labourMinutesWaiting: 0,
      },
    ],
  ]),
});

const list = (show: "all" | "mine" | "overdue", w: CompanyProjectWork | null, f = ANY) => {
  const { shown, notNarrowed } = listedProjects(PROJECTS, f, show, w, ME);
  return { ids: shown.map((p) => p.id), notNarrowed };
};

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|")
    .replaceAll("&#x27;", "'");
function page(
  money: CompanyProjectTotals | null,
  w: CompanyProjectWork | null,
  more: {
    tools?: ProjectTools;
    reading?: boolean;
    notNarrowed?: "mine" | "overdue" | null;
  } = {},
) {
  const tools = more.tools ?? "advanced";
  const dashboard = projectDashboard(PROJECTS, money, w, {
    status: "all",
    tools,
    today: ME.today,
  });
  return text(
    renderToStaticMarkup(
      <>
        <ProjectsOverview
          dashboard={dashboard}
          reading={more.reading}
          notNarrowed={more.notNarrowed ?? null}
          tools={tools}
          costsHref={null}
        />
        {dashboard.money ? (
          <ProjectsBreakdown
            money={dashboard.money.projects}
            covers={dashboard.covers}
            tools={tools}
          />
        ) : null}
      </>,
    ),
  );
}

describe("the list", () => {
  it("narrows to Mine and Overdue by their tasks too", () => {
    expect(list("mine", WORK)).toEqual({ ids: ["my-task", "i-manage"], notNarrowed: null });
    expect(list("overdue", WORK)).toEqual({ ids: ["late-task", "i-manage"], notNarrowed: null });
  });

  it.each([
    ["mine", "your"],
    ["overdue", "overdue"],
  ] as const)("keeps every project under %s without the tasks, and says so", (show, word) => {
    const { ids, notNarrowed } = list(show, null);
    expect(ids).toEqual(PROJECTS.map((p) => p.id));
    expect(page(totals(), null, { notNarrowed })).toContain(
      `The tasks couldn't be read, so none are counted. The money isn't affected. The list isn't narrowed to ${word} projects either. Reload the page to try again.`,
    );
  });

  it("still applies the filters that need no tasks", () => {
    expect(list("mine", null, { ...ANY, status: "done" as never }).ids).toEqual(["finished"]);
    expect(list("all", null).notNarrowed).toBeNull();
  });
});

describe("the cards and charts", () => {
  it("lose only the money when the money can't be read", () => {
    const shown = page(null, WORK);
    expect(shown).toContain(
      "The money couldn't be read, so none is shown. Tasks and dates aren't affected. Reload the page to try again.",
    );
    expect(shown).toContain("|Overdue tasks|2|");
    expect(shown).toContain("|Off track|1|");
    expect(shown).toContain("|Budget used|Not read|");
    expect(shown).toContain("To do");
    expect(shown).not.toContain("₦");
    expect(shown).not.toContain("isn't narrowed");
  });

  it("lose only the tasks when the tasks can't be read", () => {
    const shown = page(totals(), null);
    expect(shown).toContain("|Overdue tasks|Not read|");
    expect(shown).toContain("|Off track|Not read|");
    expect(shown).toContain("|Budget used|40%|");
    // With Simple tools the end date alone decides, and that is known.
    expect(page(totals(), null, { tools: "simple" })).toContain("|Off track|1|");
  });

  it("say the money is on its way, not that it failed, while it is read", () => {
    const shown = page(null, WORK, { reading: true });
    expect(shown).toContain("|Budget used|Reading…|");
    expect(shown).not.toContain("couldn't be read");
  });

  it("say it once when neither can be read", () => {
    expect(page(null, null)).toContain(
      "The money and the tasks couldn't be read, so none are shown. Reload the page to try again.",
    );
  });

  it("say nothing when both were read", () => {
    expect(page(totals(), WORK)).not.toMatch(/couldn't be read|Not read/);
  });
});

describe("what the money covers", () => {
  it("names a hidden part in the chart's line and its table, as the card does", () => {
    const shown = page(totals({ costs: true, materials: true, labour: false }), WORK, {
      tools: "simple",
    });
    expect(shown).toContain("to the end of this month. Without labour|");
    expect(shown).toContain("|Cost so far, without labour|");
    expect(shown).not.toContain("Pay for days not on a project");
    expect(page(totals(), WORK, { tools: "simple" })).not.toMatch(/without/i);
  });

  it("says pay for other days isn't here, and what the breakdown's total covers", () => {
    const shown = page(totals(), WORK);
    expect(shown).toContain("Pay for days not on a project isn't here.");
    expect(shown).toContain("|Total, open projects|");
    expect(
      shown.match(/Open projects, from their first day to the end of this month/g),
    ).toHaveLength(2);
  });
});

describe("the reads", () => {
  it.each([loadProjectTotals, loadProjectWork])("throw on an error (%o)", async (load) => {
    const refused = { rpc: async () => ({ data: null, error: { code: "57014" } }) };
    await expect(load(refused as never, "org")).rejects.toThrow("57014");
  });
});
