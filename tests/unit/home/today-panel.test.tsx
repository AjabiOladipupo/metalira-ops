import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { TodayPanel } from "@/components/shell/today-panel";
import { companyTab } from "@/lib/company-tab";
import { OTHER_COMPANY, readToday } from "@/lib/home/read-today";
import { ALL_CLEAR, buildToday, failedToday, type TodayList } from "@/lib/home/today";
import { sayWith } from "@/lib/words";

const draw = (list: TodayList | null) =>
  renderToStaticMarkup(
    <TodayPanel list={list} titleId="t" onRetry={() => undefined} onClose={() => undefined} />,
  );

describe("the bell's panel", () => {
  it("says it is checking while the list is read, and nothing about what waits", () => {
    const html = draw(null);
    expect(html).toContain("bell-loading");
    expect(html).toContain("Checking what needs you.");
    expect(html).not.toContain(ALL_CLEAR);
    expect(html).not.toContain("Try again");
  });

  it("lists each row's number, title, sentence and its own link", () => {
    const list = buildToday({ managerInvites: 1, leave: 3 });
    const html = draw(list);
    for (const row of list.rows) {
      expect(html).toContain(`href="${row.action.href}"`);
      expect(html).toContain(`data-testid="bell-${row.key}"`);
      expect(html).toContain(`>${row.figure}<`);
      expect(html).toContain(row.title);
      expect(html).toContain(row.action.label);
    }
    expect(html).toContain("3 leave requests for you to decide.");
    expect(html).toContain("Needs you today: 2 things");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain(ALL_CLEAR);
  });

  it("uses the company's own words, as Home does", () => {
    const say = sayWith({ place: "branch", people: "staff", clientSites: false });
    expect(draw(buildToday({ certificates: 2 }, say))).toContain("uploaded by staff waiting");
  });

  it("is all clear only when every read worked", () => {
    const html = draw(buildToday({ leave: 0 }));
    expect(html).toContain("bell-clear");
    expect(html).toContain(ALL_CLEAR);
    expect(html).not.toContain("Try again");
  });

  it("shows the rows it read and what it couldn't check, with a retry", () => {
    const html = draw(buildToday({ managerInvites: 1, leave: null }));
    expect(html).toContain("bell-manager_invites");
    expect(html).toContain("check leave just now.");
    expect(html).toContain("Try again");
    expect(html).not.toContain(ALL_CLEAR);
  });

  it("offers a retry when nothing could be read, and never says all clear", () => {
    const html = draw(failedToday());
    expect(html).toContain("check what needs you just now.");
    expect(html).toContain("Try again");
    expect(html).not.toContain(ALL_CLEAR);
    expect(html).not.toContain("nothing waiting");
  });
});

describe("reading the list for the panel", () => {
  const answers = (body: unknown, init?: ResponseInit) =>
    vi.fn(async () => Response.json(body, init)) as unknown as typeof fetch;

  it("returns the list the server read, asked for afresh", async () => {
    const list = buildToday({ managerInvites: 1 });
    const fetcher = answers(list);
    expect(await readToday("org", undefined, fetcher)).toEqual(list);
    expect(fetcher).toHaveBeenCalledWith(
      "/app/today?company=org",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("asks nothing on a tab left on another company", async () => {
    const [a, b] = ["1", "2"].map((n) => `${n.repeat(8)}-1111-4111-8111-${n.repeat(12)}`) as [
      string,
      string,
    ];
    const cookie = { cookie: `mo_org_open=${b}` };
    vi.stubGlobal("document", cookie);
    companyTab.mark("shell", a, []);
    companyTab.mark("page", a);
    try {
      const fetcher = answers(buildToday({ managerInvites: 1 }));
      expect(await readToday(a, undefined, fetcher)).toEqual(failedToday());
      expect(fetcher).not.toHaveBeenCalled();
      cookie.cookie = `mo_org_open=${a}`;
      await readToday(a, undefined, fetcher);
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      companyTab.unmark("shell", a);
      companyTab.unmark("page", a);
      vi.unstubAllGlobals();
    }
  });

  it("asks nothing until the page's company is known, then names it", async () => {
    const fetcher = answers({ rows: [], unavailable: [], total: 0 });
    let arrive: (id: string) => void = () => undefined;
    const reading = readToday(new Promise((resolve) => (arrive = resolve)), undefined, fetcher);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetcher).not.toHaveBeenCalled();
    arrive("org");
    expect((await reading) as TodayList).toMatchObject({ rows: [], unavailable: [] });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/app/today?company=org", expect.anything());
  });

  it("stops waiting for a company that never comes, and asks nothing", async () => {
    const fetcher = answers({ rows: [], unavailable: [], total: 0 });
    const controller = new AbortController();
    const reading = readToday(new Promise(() => undefined), controller.signal, fetcher);
    controller.abort();
    expect(await reading).toEqual(failedToday());
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("says when the active company is no longer the page's", async () => {
    const fetcher = answers(null, { status: 409 });
    expect(await readToday("org", undefined, fetcher)).toBe(OTHER_COMPANY);
  });

  it("counts a refusal, another page, an odd answer or no connection as failed", async () => {
    const page = (async () => new Response("<html></html>")) as typeof fetch;
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    for (const fetcher of [
      answers(null, { status: 401 }),
      answers(null),
      answers({}),
      page,
      offline,
    ])
      expect(await readToday("org", undefined, fetcher)).toEqual(failedToday());
  });
});
