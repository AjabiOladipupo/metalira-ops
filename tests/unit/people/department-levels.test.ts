/** Slice 12.6: the pure department-tree helpers the screens, filters, import and export share. */
import { describe, expect, it } from "vitest";

import {
  countUnder,
  departmentOptions,
  departmentOptionsOf,
  departmentPaths,
  inTreeOrder,
  isDepartmentNamed,
  isInDepartment,
  levelsUnder,
  parentChoices,
  parentLabel,
  pathLabel,
  withUnderLabel,
  type DepartmentNode,
} from "@/lib/departments";

const node = (id: string, name: string, parentId: string | null = null): DepartmentNode => ({
  id,
  name,
  parentId,
});
const TREE = [
  node("dis", "Dispatch", "war"),
  node("war", "Warehouse", "ops"),
  node("ops", "Operations"),
  node("acc", "Accounts"),
  node("cle", "Cleaning", "ops"),
];
const values = (options: { value: string }[]) => options.map((o) => o.value);

describe("department paths", () => {
  const paths = departmentPaths(TREE);

  it("run from the top down", () => {
    expect(pathLabel(paths.get("dis")!)).toBe("Operations > Warehouse > Dispatch");
    expect(parentLabel(paths.get("dis")!)).toBe("Operations > Warehouse");
    expect(pathLabel(paths.get("ops")!)).toBe("Operations");
    expect(parentLabel(paths.get("ops")!)).toBeNull();
  });

  it("count a person in every department above theirs", () => {
    expect(isInDepartment(paths.get("dis")!, "ops")).toBe(true);
    expect(isInDepartment(paths.get("ops")!, "dis")).toBe(false);
  });

  it("stop on a loop and skip a parent that isn't readable", () => {
    const loop = departmentPaths([node("a", "A", "b"), node("b", "B", "a")]);
    expect(loop.get("a")).toHaveLength(2);
    expect(pathLabel(departmentPaths([node("x", "X", "gone")]).get("x")!)).toBe("X");
  });
});

describe("department lists", () => {
  it("read as a tree, by name at every level", () => {
    expect(inTreeOrder(TREE).map((d) => d.id)).toEqual(["acc", "ops", "cle", "war", "dis"]);
    expect(inTreeOrder([node("x", "X", "gone")]).map((d) => d.id)).toEqual(["x"]);
    expect(departmentOptions(TREE)[4]).toEqual({
      value: "dis",
      label: "Operations > Warehouse > Dispatch",
    });
  });

  it("offer a team only its own departments and the ones above them", () => {
    const paths = departmentPaths(TREE);
    expect(
      values(departmentOptionsOf([{ departmentPath: paths.get("war")! }, { departmentPath: [] }])),
    ).toEqual(["ops", "war"]);
  });
});

describe("naming a department", () => {
  it("says how many departments are under it", () => {
    expect(withUnderLabel("Operations", countUnder(TREE, "ops"))).toBe(
      "Operations and 3 departments under it",
    );
    expect(withUnderLabel("Warehouse", countUnder(TREE, "war"))).toBe(
      "Warehouse and 1 department under it",
    );
    expect(withUnderLabel("Dispatch", countUnder(TREE, "dis"))).toBe("Dispatch");
  });

  it("takes its own name or its path, whatever the case and spacing", () => {
    const warehouse = { name: "Warehouse", path: "Operations > Warehouse" };
    for (const said of ["warehouse", " Operations  > Warehouse", "operations>warehouse"]) {
      expect(isDepartmentNamed(warehouse, said)).toBe(true);
    }
    expect(isDepartmentNamed(warehouse, "Operations")).toBe(false);
    expect(isDepartmentNamed(warehouse, "Accounts > Warehouse")).toBe(false);
  });
});

describe("parentChoices", () => {
  it("never offers itself, one under it or a fourth level", () => {
    expect(levelsUnder(TREE, "ops")).toBe(3);
    expect(values(parentChoices(TREE, "ops"))).toEqual([]);
    expect(values(parentChoices(TREE, "war"))).toEqual(["acc", "ops"]);
    expect(values(parentChoices(TREE, "acc"))).toEqual(["ops", "cle", "war"]);
    expect(values(parentChoices(TREE, null))).toEqual(["acc", "ops", "cle", "war"]);
  });
});
