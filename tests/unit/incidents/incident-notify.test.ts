import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Slice L2.17: who is emailed about a high-severity incident, and under which cap.
 * - Security review M2: the claim is the incident's own (claim_incident_high_email, at most 5
 *   incidents a company a day in the database), never the shared manager email cap that payroll,
 *   leave and worker notices depend on. A refused claim sends nothing (the in-app banner stays).
 * - Security review L5: members whose custom role hides Live attendance aren't emailed.
 * The admin client is a small in-memory stand-in.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const INCIDENT = "00000000-0000-4000-8000-000000000002";
const HIDING_ROLE = "00000000-0000-4000-8000-000000000003";
const SHOWING_ROLE = "00000000-0000-4000-8000-000000000004";

type Row = Record<string, unknown>;

const state = {
  memberships: [] as Row[],
  about: {} as Row,
  claim: true,
  rpcCalls: [] as { name: string; args: Row }[],
};

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc(name: string, args: Row) {
      state.rpcCalls.push({ name, args });
      return Promise.resolve({
        data: name === "claim_incident_high_email" ? state.claim : null,
        error: null,
      });
    },
    from(table: string) {
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "eq", "overlaps", "order", "limit", "in", "not"]) {
        builder[name] = () => builder;
      }
      builder.maybeSingle = () =>
        Promise.resolve({
          data:
            table === "incidents"
              ? {
                  id: INCIDENT,
                  current_severity: "high",
                  occurred_at: "2026-12-03T22:40:00Z",
                  reported_by: id(9),
                  sites: { name: "Apapa Warehouse 3" },
                  kind: { name: "Security" },
                  organisations: { name: "Test Ltd", timezone: "Africa/Lagos" },
                  about_supervisor: false,
                  about_user_id: null,
                  about_membership_id: null,
                  about_worker_id: null,
                  ...state.about,
                }
              : null,
          error: null,
        });
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data:
            table === "memberships"
              ? state.memberships
              : table === "custom_roles"
                ? [
                    { id: HIDING_ROLE, areas: ["payroll", "people"] },
                    { id: SHOWING_ROLE, areas: ["attendance"] },
                  ]
                : [],
          error: null,
        }).then(resolve);
      return builder;
    },
    auth: {
      admin: {
        getUserById: (userId: string) =>
          Promise.resolve({
            data: {
              user: {
                email: `${userId.slice(-4)}@example.test`,
                email_confirmed_at: "2026-11-01T09:00:00Z",
              },
            },
          }),
      },
    },
  }),
}));

const sent: string[] = [];
vi.mock("@/server/email/send", () => ({
  sendEmail: (message: { to: string }) => {
    sent.push(message.to);
    return Promise.resolve();
  },
}));
vi.mock("@/server/email/config", () => ({ emailAppUrl: () => "https://app.example.test" }));

const { notifyHighIncident } = await import("@/server/workforce/incident-notify");

function id(n: number): string {
  return `00000000-0000-4000-8000-0000000010${String(n).padStart(2, "0")}`;
}
const to = (userId: string) => `${userId.slice(-4)}@example.test`;

beforeEach(() => {
  state.memberships = [
    { user_id: id(1), packs: ["ops_manager"], custom_role_id: null },
    { user_id: id(2), packs: ["ops_manager"], custom_role_id: HIDING_ROLE },
    { user_id: id(3), packs: ["ops_manager"], custom_role_id: SHOWING_ROLE },
    { user_id: id(9), packs: ["ops_manager"], custom_role_id: null },
    { user_id: id(4), packs: ["owner"], custom_role_id: null },
  ];
  state.about = {};
  state.claim = true;
  state.rpcCalls = [];
  sent.length = 0;
});

describe("notifyHighIncident", () => {
  it("claims under the incident emails' own cap, never the shared manager cap (M2)", async () => {
    expect(await notifyHighIncident(ORG, INCIDENT)).toBe(2);
    expect(state.rpcCalls.map((c) => c.name)).toEqual(["claim_incident_high_email"]);
    expect(state.rpcCalls[0]!.args).toEqual({
      p_organisation_id: ORG,
      p_incident_id: INCIDENT,
      p_recipients: 2,
    });
  });

  it("sends nothing once the company's 5 a day are used (M2)", async () => {
    state.claim = false;
    expect(await notifyHighIncident(ORG, INCIDENT)).toBe(0);
    expect(sent).toEqual([]);
  });

  it("leaves out members whose role hides Live attendance, and the reporter (L5)", async () => {
    await notifyHighIncident(ORG, INCIDENT);
    expect(sent).toEqual([to(id(1)), to(id(3))]);
  });

  it("falls back to owners when every ops manager is left out (L5)", async () => {
    state.memberships = [
      { user_id: id(2), packs: ["ops_manager"], custom_role_id: HIDING_ROLE },
      { user_id: id(4), packs: ["owner"], custom_role_id: null },
    ];
    expect(await notifyHighIncident(ORG, INCIDENT)).toBe(1);
    expect(sent).toEqual([to(id(4))]);
  });

  it("never emails the person a report about a supervisor names (FU.1 review M1)", async () => {
    state.memberships = [
      { id: "m1", user_id: id(1), worker_id: null, packs: ["ops_manager"], custom_role_id: null },
      { id: "m3", user_id: id(3), worker_id: "w3", packs: ["ops_manager"], custom_role_id: null },
      { id: "m5", user_id: id(5), worker_id: null, packs: ["ops_manager"], custom_role_id: null },
      { id: "m4", user_id: id(4), worker_id: null, packs: ["owner"], custom_role_id: null },
    ];
    // Named by membership, by worker record and by user: each left out.
    state.about = { about_supervisor: true, about_membership_id: "m1" };
    await notifyHighIncident(ORG, INCIDENT);
    expect(sent).toEqual([to(id(3)), to(id(5))]);
    sent.length = 0;
    state.about = { about_supervisor: true, about_worker_id: "w3", about_user_id: id(5) };
    await notifyHighIncident(ORG, INCIDENT);
    expect(sent).toEqual([to(id(1))]);
    // An owner who is named isn't emailed either, even as the only one left.
    sent.length = 0;
    state.memberships = [
      { id: "m4", user_id: id(4), worker_id: null, packs: ["owner"], custom_role_id: null },
    ];
    state.about = { about_supervisor: true, about_membership_id: "m4" };
    expect(await notifyHighIncident(ORG, INCIDENT)).toBe(0);
    // Without the mark, nobody is left out.
    state.about = { about_supervisor: false, about_membership_id: "m4" };
    expect(await notifyHighIncident(ORG, INCIDENT)).toBe(1);
  });
});
