/**
 * Slice HO.2 (owner, 3 Dec 2026): a finance user who line-manages rosters their own team at
 * offices like any line manager. The app lets finance try the roster (screen and capabilities);
 * the database narrows it to their team at their team's offices (private.roster_site_scope), so
 * finance with no team rosters nothing. Office post setup stays with owner, admin, ops_manager
 * and HR.
 */
import { describe, expect, it } from "vitest";

import { findCapability } from "@/server/capabilities/registry";
import { canEditOfficePosts } from "@/server/sites/office-posts";
import {
  ROSTER_SITE_ROLES,
  assignShiftSpec,
  canEditRoster,
  copyLastWeekSpec,
  publishRosterSpec,
  removeAssignmentSpec,
} from "@/server/workforce/roster";

describe("who may try the roster (HO.2)", () => {
  it("admits finance as a line manager, beside hr and line_manager", () => {
    expect([...ROSTER_SITE_ROLES].sort()).toEqual(
      ["admin", "finance", "hr", "line_manager", "ops_manager", "owner", "super_admin"].sort(),
    );
    for (const spec of [
      assignShiftSpec,
      removeAssignmentSpec,
      copyLastWeekSpec,
      publishRosterSpec,
    ]) {
      expect(spec.roles).toContain("finance");
    }
    for (const name of [
      "roster.week",
      "roster.assign",
      "roster.remove_assignment",
      "roster.copy_last_week",
      "roster.publish",
    ]) {
      expect(findCapability(name)?.roles, name).toContain("finance");
    }
  });

  it("keeps building every site's roster and office posts away from finance", () => {
    expect(canEditRoster("finance")).toBe(false);
    expect(canEditOfficePosts("finance")).toBe(false);
    expect(findCapability("office_posts.add")?.roles).not.toContain("finance");
  });
});
