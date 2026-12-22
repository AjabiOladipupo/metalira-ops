import { labelInWords } from "@/lib/label-words";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageTabs } from "@/components/dashboard/page-tabs";
import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { billingOff, hasAnyPack, projectsOff } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  STOCK_MANAGERS,
  STOCK_MOVEMENT_LABELS,
  STOCK_UNIT_LABELS,
  formatQuantity,
  isLowStock,
  unitCost,
  type StockUnit,
} from "@/lib/materials/stock";
import { formatNaira, sumKobo } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { canAccessHref } from "@/lib/nav";
import { getPageSession } from "@/server/identity/session";
import { loadTaggableProjects } from "@/server/projects/projects";
import {
  loadItems,
  loadOnHand,
  loadRecentMovements,
  loadReturnOptions,
  loadStores,
} from "@/server/materials/stock";

import { RouteGate } from "../_shell/slots";
import {
  AddItemForm,
  AddStoreForm,
  CountForm,
  ItemSettingsForm,
  MovementForm,
  SeedItemsForm,
  StoreSettingsForm,
  type Option,
} from "./_components/stock-forms";

export const metadata: Metadata = { title: "Stores" };

const SET_UP = "/app/stores?tab=setup";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const qty = (q: bigint, unit: StockUnit | undefined) =>
  `${formatQuantity(q)} ${unit ? STOCK_UNIT_LABELS[unit] : ""}`.trim();

/**
 * Stores (slice 7.2; docs/PHASE_7.md "What 7.2 built"): what each store holds and its value at
 * weighted-average cost, low stock, recent movements, and for the managers (owner, super admin,
 * operations manager) and each store's keeper the movement form and a count. Managers also set up
 * stores and items. Finance and admins read; a keeper sees only the stores they keep.
 */
async function Stores({
  searchParams,
}: {
  searchParams: PageProps<"/app/stores">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const isManager = hasAnyPack(access, STOCK_MANAGERS);
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const query = await searchParams;

  const [stores, items, onHand, movements, sites, me, projects, returns] = await Promise.all([
    loadStores(supabase, organisationId),
    loadItems(supabase, organisationId),
    loadOnHand(supabase, organisationId),
    loadRecentMovements(supabase, organisationId),
    supabase
      .from("sites")
      .select("id, name, kind, is_placeholder, status")
      .eq("organisation_id", organisationId)
      .order("name"),
    supabase
      .from("memberships")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("user_id", session.user.id)
      .maybeSingle(),
    // Slice 8.0: an issue or a return may name a project (never a cancelled one).
    canAccessHref(access, "/app/projects")
      ? loadTaggableProjects(supabase, organisationId)
      : Promise.resolve([]),
    // Slice 12.0: what was issued before a part was switched off may still come back.
    billingOff(access) || projectsOff(access)
      ? loadReturnOptions(supabase, organisationId)
      : Promise.resolve({ sites: [], projects: [] }),
  ]);
  if (sites.error) throw new Error(`Could not read sites (${sites.error.code})`);
  const [team, categories] = isManager
    ? await Promise.all([
        supabase.rpc("team_members", { p_organisation_id: organisationId }),
        supabase
          .from("cost_categories")
          .select("id, name, kind, status")
          .eq("organisation_id", organisationId)
          .eq("kind", "direct")
          .eq("status", "active")
          .order("name"),
      ])
    : [null, null];

  const siteName = new Map((sites.data ?? []).map((s) => [s.id, s.name]));
  const siteOptions: Option[] = (sites.data ?? [])
    .filter((s) => !s.is_placeholder && s.status !== "archived")
    // Slice 12.0: only branches while Clients and billing is off.
    .filter((s) => s.kind === "office" || !billingOff(access))
    .map((s) => ({ value: s.id, label: s.kind === "office" ? say`${s.name} ({office})` : s.name }));
  const keeperOptions: Option[] = (team?.data ?? [])
    .filter((m) =>
      m.packs.some((p) =>
        ["owner", "super_admin", "admin", "finance", "ops_manager", "line_manager"].includes(p),
      ),
    )
    .map((m) => ({ value: m.membership_id, label: m.full_name || m.email }));
  const keeperName = new Map(keeperOptions.map((k) => [k.value, k.label]));
  const categoryOptions: Option[] = (categories?.data ?? []).map((c) => ({
    value: c.id,
    label: c.name,
  }));

  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const item = new Map(items.map((i) => [i.id, i]));
  const activeStores = stores.filter((s) => s.status === "active");
  const myMembershipId = me.data?.id ?? null;
  const movable = activeStores.filter(
    (s) => isManager || (myMembershipId !== null && s.keeperMembershipId === myMembershipId),
  );
  const storeFilter = stores.some((s) => s.id === first(query.store)) ? first(query.store)! : "";
  const rows = onHand
    .filter((r) => !storeFilter || r.storeId === storeFilter)
    .filter((r) => r.qtyMilli !== 0n || r.valueKobo !== 0n || storeFilter)
    .sort((a, b) =>
      `${storeName.get(a.storeId)}|${item.get(a.itemId)?.name}`.localeCompare(
        `${storeName.get(b.storeId)}|${item.get(b.itemId)?.name}`,
      ),
    );
  const low = onHand.filter((r) => {
    const i = item.get(r.itemId);
    const s = stores.find((x) => x.id === r.storeId);
    return (
      i?.status === "active" &&
      s?.status === "active" &&
      (!storeFilter || r.storeId === storeFilter) &&
      isLowStock(r.qtyMilli, i.reorderLevelMilli)
    );
  });
  // Slice 13.4: the daily form first, stores and items in a tab of their own (managers only).
  const setUp = isManager && first(query.tab) === "setup";
  const totalValue = sumKobo(rows.map((r) => r.valueKobo));
  const shownMovements = movements.filter((m) => !storeFilter || m.storeId === storeFilter);
  const countStore = movable.find((s) => s.id === storeFilter) ?? null;
  const countLines = countStore
    ? onHand
        .filter((r) => r.storeId === countStore.id && item.get(r.itemId)?.status === "active")
        .map((r) => {
          const i = item.get(r.itemId)!;
          return {
            itemId: r.itemId,
            label: `${i.name} (${STOCK_UNIT_LABELS[i.unit]})`,
            expected: qty(r.qtyMilli, i.unit),
            expectedMilli: r.qtyMilli.toString(),
          };
        })
        .sort((a, b) => a.label.localeCompare(b.label))
    : [];
  const activeItems = items.filter((i) => i.status === "active");
  // The "Record a movement" section below is drawn under exactly this condition.
  const canRecord = movable.length > 0 && activeItems.length > 0;

  return (
    <>
      <PageHeader
        eyebrow="Money overview"
        title="Stores"
        description={`${activeStores.length} ${activeStores.length === 1 ? "store" : "stores"}, ${formatNaira(totalValue)} in stock at average cost`}
      />

      {isManager ? (
        <PageTabs
          label="Stores"
          current={setUp ? "setup" : "stock"}
          tabs={[
            {
              id: "stock",
              label: "Stock",
              href: storeFilter ? `/app/stores?store=${storeFilter}` : "/app/stores",
            },
            { id: "setup", label: "Set up", href: SET_UP },
          ]}
        />
      ) : null}

      {setUp ? (
        <>
          <section aria-labelledby="store-setup" className="flex flex-col gap-3">
            <h2 id="store-setup" className="m-0 type-h3">
              Stores
            </h2>
            {stores.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {stores.map((s) => (
                  <li
                    key={s.id}
                    className="flex flex-col gap-2 rounded-lg border border-line px-4 py-3"
                  >
                    <span>
                      {s.name}{" "}
                      <span className="text-sm text-fg-muted">
                        · {siteName.get(s.siteId) ?? "Not found"}
                        {s.keeperMembershipId
                          ? ` · Kept by ${keeperName.get(s.keeperMembershipId) ?? "a former member"}`
                          : ""}
                        {s.status === "archived" ? " · Archived" : ""}
                      </span>
                    </span>
                    <StoreSettingsForm
                      storeId={s.id}
                      keeperMembershipId={s.keeperMembershipId}
                      archived={s.status === "archived"}
                      keepers={keeperOptions}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            <AddStoreForm sites={siteOptions} keepers={keeperOptions} />
          </section>

          <section aria-labelledby="item-setup" className="flex flex-col gap-3">
            <h2 id="item-setup" className="m-0 type-h3">
              Items
            </h2>
            {items.length === 0 ? (
              <EmptyState
                message="No items yet. Add the suggested ones, or your own below."
                action={<SeedItemsForm />}
              />
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {items.map((i) => (
                  <li
                    key={i.id}
                    className="flex flex-col gap-2 rounded-lg border border-line px-4 py-3"
                  >
                    <span>
                      {i.name}{" "}
                      <span className="text-sm text-fg-muted">
                        · {STOCK_UNIT_LABELS[i.unit]} · {i.isEquipment ? "Equipment" : "Consumable"}
                        {i.status === "archived" ? " · Archived" : ""}
                      </span>
                    </span>
                    <details>
                      <summary className="cursor-pointer text-sm font-semibold">Change</summary>
                      <div className="pt-2">
                        <ItemSettingsForm
                          itemId={i.id}
                          reorderLevel={formatQuantity(i.reorderLevelMilli)}
                          categoryId={i.categoryId}
                          archived={i.status === "archived"}
                          categories={categoryOptions}
                        />
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            )}
            <AddItemForm categories={categoryOptions} />
          </section>
        </>
      ) : (
        <>
          {canRecord ? (
            <section aria-labelledby="record-movement" className="flex flex-col gap-3">
              <h2 id="record-movement" className="m-0 type-h3">
                Record a movement
              </h2>
              <p className="m-0 text-sm text-fg-muted">
                Issues, transfers and write-offs move at the store&apos;s weighted-average cost.
                Equipment above ₦100,000 a unit goes to costs, spread over 12 months.
              </p>
              <MovementForm
                stores={movable.map((s) => ({ value: s.id, label: s.name }))}
                allStores={activeStores.map((s) => ({ value: s.id, label: s.name }))}
                items={activeItems.map((i) => ({
                  value: i.id,
                  label: `${i.name} (${STOCK_UNIT_LABELS[i.unit]})`,
                }))}
                sites={siteOptions}
                projects={projects}
                returnSites={returns.sites.filter(
                  (s) => !siteOptions.some((o) => o.value === s.value),
                )}
                returnProjects={returns.projects}
                canOverride={isManager}
                today={today}
              />
            </section>
          ) : null}

          {stores.length === 0 ? (
            <EmptyState
              message={
                isManager
                  ? "No stores yet. Add the first one in Set up."
                  : "No stores you keep yet. An owner or operations manager names a store's keeper."
              }
              action={
                isManager ? (
                  <Button asChild className="h-11 rounded-lg px-5">
                    <Link href={`${SET_UP}#store-setup`}>Add a store</Link>
                  </Button>
                ) : undefined
              }
              noAction="A person who is not a store manager is told who names a keeper."
            />
          ) : (
            <>
              <form
                method="get"
                action="/app/stores"
                aria-label="Choose a store"
                className="flex flex-wrap items-end gap-3"
              >
                <label className="flex min-w-[min(100%,240px)] flex-col gap-1.5 text-[13px] font-medium">
                  Store
                  <select
                    name="store"
                    defaultValue={storeFilter}
                    className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
                  >
                    <option value="">Every store</option>
                    {stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.status === "archived" ? " (archived)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <Button type="submit" variant="outline">
                  Show
                </Button>
                {storeFilter ? (
                  <Button asChild variant="ghost">
                    <Link href="/app/stores">Every store</Link>
                  </Button>
                ) : null}
              </form>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
                <KpiTile label="Value in stock" value={formatNaira(totalValue)} variant="filled" />
                <KpiTile
                  label="Items held"
                  value={String(rows.filter((r) => r.qtyMilli > 0n).length)}
                  variant="filled"
                />
                <KpiTile label="Low stock" value={String(low.length)} variant="filled" />
              </div>

              <section aria-labelledby="low-stock" className="flex flex-col gap-3">
                <h2 id="low-stock" className="m-0 type-h3">
                  Low stock
                </h2>
                {low.length === 0 ? (
                  <p className="m-0 text-sm text-fg-muted">
                    Nothing at or below its reorder level.
                  </p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="low-stock">
                    {low.map((r) => {
                      const i = item.get(r.itemId)!;
                      return (
                        <li
                          key={`${r.storeId}:${r.itemId}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-4 py-2"
                        >
                          <span>
                            {i.name}{" "}
                            <span className="text-sm text-fg-muted">
                              · {storeName.get(r.storeId)}
                            </span>
                          </span>
                          <span className="text-sm tabular-nums">
                            {qty(r.qtyMilli, i.unit)} of {qty(i.reorderLevelMilli, i.unit)} reorder
                            level
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section aria-labelledby="on-hand" className="flex flex-col gap-3">
                <h2 id="on-hand" className="m-0 type-h3">
                  On hand
                </h2>
                {rows.length === 0 ? (
                  <EmptyState
                    message={
                      canRecord
                        ? "Nothing in stock yet. Record a purchase above."
                        : isManager
                          ? "Nothing in stock yet. Add an item first, then record a purchase."
                          : "Nothing in stock yet. An owner or operations manager adds the items."
                    }
                    action={
                      canRecord ? (
                        <Button asChild className="h-11 rounded-lg px-5">
                          <Link href="#record-movement">Record a purchase</Link>
                        </Button>
                      ) : isManager ? (
                        <Button asChild className="h-11 rounded-lg px-5">
                          <Link href={`${SET_UP}#item-setup`}>Add an item first</Link>
                        </Button>
                      ) : undefined
                    }
                    noAction="A person who is not a store manager is told who adds the items."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table
                      className="w-full min-w-[520px] border-collapse text-sm"
                      data-testid="stock-on-hand"
                    >
                      <thead>
                        <tr className="text-left text-fg-muted">
                          <th scope="col" className="py-2 pr-3 font-medium">
                            Item
                          </th>
                          <th scope="col" className="py-2 pr-3 font-medium">
                            Store
                          </th>
                          <th scope="col" className="py-2 pr-3 text-right font-medium">
                            On hand
                          </th>
                          <th scope="col" className="py-2 pr-3 text-right font-medium">
                            Average cost
                          </th>
                          <th scope="col" className="py-2 text-right font-medium">
                            Value
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const i = item.get(r.itemId);
                          return (
                            <tr
                              key={`${r.storeId}:${r.itemId}`}
                              className="border-t border-line"
                              data-testid="stock-row"
                            >
                              <th scope="row" className="py-2 pr-3 text-left font-normal">
                                {i?.name ?? "Not found"}
                                {i?.isEquipment ? (
                                  <span className="text-fg-muted"> · Equipment</span>
                                ) : null}
                              </th>
                              <td className="py-2 pr-3">
                                {storeName.get(r.storeId) ?? "Not found"}
                              </td>
                              <td
                                className="py-2 pr-3 text-right tabular-nums"
                                data-testid="stock-qty"
                              >
                                {qty(r.qtyMilli, i?.unit)}
                              </td>
                              <td className="py-2 pr-3 text-right tabular-nums">
                                {r.qtyMilli > 0n
                                  ? formatNaira(unitCost(r.qtyMilli, r.valueKobo))
                                  : "–"}
                              </td>
                              <td
                                className="py-2 text-right tabular-nums"
                                data-testid="stock-value"
                              >
                                {formatNaira(r.valueKobo)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {countStore ? (
            <section aria-labelledby="count" className="flex flex-col gap-3">
              <h2 id="count" className="m-0 type-h3">
                Count {countStore.name}
              </h2>
              {countLines.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">Nothing has moved in this store yet.</p>
              ) : (
                <CountForm storeId={countStore.id} lines={countLines} today={today} />
              )}
            </section>
          ) : movable.length > 0 && stores.length > 0 ? (
            <p className="m-0 text-sm text-fg-muted">Choose a store above to count it.</p>
          ) : null}

          {shownMovements.length > 0 ? (
            <section aria-labelledby="movements" className="flex flex-col gap-3">
              <h2 id="movements" className="m-0 type-h3">
                Recent movements
              </h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="stock-movements">
                {shownMovements.map((m) => {
                  const i = item.get(m.itemId);
                  return (
                    <li
                      key={m.id}
                      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 rounded-xl border border-line px-4 py-3"
                      data-testid="stock-movement"
                    >
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-semibold">
                          {labelInWords(STOCK_MOVEMENT_LABELS[m.kind], say)}:{" "}
                          {i?.name ?? "Not found"} · {qty(m.qtyMilli, i?.unit)}
                        </span>
                        <span className="text-sm text-fg-muted">
                          {storeName.get(m.storeId) ?? "Not found"}
                          {m.siteId ? ` · ${siteName.get(m.siteId) ?? "Not found"}` : ""}
                          {m.supplier ? ` · ${m.supplier}` : ""} · {formatDate(m.movementDate)}
                        </span>
                        {m.reason ? (
                          <span className="text-sm text-fg-muted">{m.reason}</span>
                        ) : null}
                        {m.override ? <Status tone="action">Below zero, overridden</Status> : null}
                        {m.costEntryId ? (
                          <Status tone="partial">Went to costs over 12 months</Status>
                        ) : null}
                      </div>
                      <span className="font-semibold tabular-nums">{formatNaira(m.valueKobo)}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

export default function Page(props: PageProps<"/app/stores">) {
  return (
    <RouteGate href="/app/stores">
      <Stores searchParams={props.searchParams} />
    </RouteGate>
  );
}
