"use client";

import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import { useActionState, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { STOCK_UNITS, STOCK_UNIT_LABELS, type StockEntryKind } from "@/lib/materials/stock";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  postCountAction,
  recordMovementAction,
  saveItemAction,
  saveStoreAction,
  seedItemsAction,
} from "@/server/materials/stock-actions";
import { keepForm } from "@/lib/keep-form";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

const entryOptions = (say: Say): { value: StockEntryKind; label: string }[] => [
  { value: "purchase", label: "Purchase into the store" },
  { value: "issue", label: say("Issue to {a site}") },
  { value: "return", label: say("Return from {a site}") },
  { value: "transfer", label: "Transfer to another store" },
  { value: "adjustment", label: "Adjustment" },
  { value: "write_off", label: "Write-off (damaged, lost or expired)" },
];

function Saved({ state, testId }: { state: CompanyFormState; testId?: string }) {
  if (!state?.ok) return null;
  return (
    <p role="status" className="m-0 text-sm font-medium" data-testid={testId}>
      {state.message}
    </p>
  );
}

/**
 * "Record a movement" (slice 7.2): a purchase takes what was paid; everything else moves at the
 * store's weighted-average cost, worked out by the database.
 */
export function MovementForm({
  stores,
  allStores,
  items,
  sites,
  projects = [],
  returnSites = [],
  returnProjects = [],
  canOverride,
  today,
}: {
  /** Stores this person may move stock in. */
  stores: readonly Option[];
  /** Every active store, for a transfer's destination. */
  allStores: readonly Option[];
  items: readonly Option[];
  sites: readonly Option[];
  /** Slice 8.0: projects an issue or a return may name (never cancelled). */
  projects?: readonly Option[];
  /** Slice 12.0: sites and projects of a switched-off part that still hold stock, for a return only. */
  returnSites?: readonly Option[];
  returnProjects?: readonly Option[];
  canOverride: boolean;
  today: string;
}) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    recordMovementAction,
    null,
  );
  const [kind, setKind] = useState<StockEntryKind>("purchase");
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const out =
    kind === "issue" || kind === "transfer" || kind === "write_off" || kind === "adjustment";
  const siteChoices = kind === "return" ? [...sites, ...returnSites] : sites;
  const projectChoices = kind === "return" ? [...projects, ...returnProjects] : projects;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Record a movement"
      className="flex flex-col gap-4"
    >
      <div className={GRID}>
        <SelectField
          label="What happened"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as StockEntryKind)}
          options={entryOptions(say)}
          error={errors?.kind}
        />
        <SelectField label="Store" name="storeId" options={stores} error={errors?.storeId} />
        <SelectField
          label="Item"
          name="itemId"
          placeholder="Choose an item"
          required
          options={items}
          error={errors?.itemId}
        />
        <Field
          label="Quantity"
          name="quantity"
          inputMode="decimal"
          required
          maxLength={16}
          hint="Up to 3 decimals, in the item's unit"
          error={errors?.quantity}
        />
        {kind === "adjustment" ? (
          <SelectField
            label="Direction"
            name="direction"
            defaultValue="down"
            options={[
              { value: "down", label: "Less than recorded" },
              { value: "up", label: "More than recorded" },
            ]}
            error={errors?.direction}
          />
        ) : null}
        {kind === "purchase" ? (
          <>
            <Field
              label="What was paid (₦)"
              name="total"
              inputMode="decimal"
              required
              maxLength={20}
              hint="The whole purchase, not a unit"
              error={errors?.total}
            />
            <Field
              label="Supplier (optional)"
              name="supplier"
              maxLength={120}
              error={errors?.supplier}
            />
          </>
        ) : null}
        {kind === "issue" || kind === "return" ? (
          <SelectField
            key={`site-${kind}`}
            label={say("{Site}")}
            name="siteId"
            placeholder={say("Choose {a site}")}
            required
            options={siteChoices}
            error={errors?.siteId}
          />
        ) : null}
        {(kind === "issue" || kind === "return") && projectChoices.length > 0 ? (
          <SelectField
            key={`project-${kind}`}
            label="Project (optional)"
            name="projectId"
            placeholder="No project"
            options={projectChoices}
            error={errors?.projectId}
          />
        ) : null}
        {kind === "transfer" ? (
          <SelectField
            label="To store"
            name="toStoreId"
            placeholder="Choose a store"
            required
            options={allStores}
            error={errors?.toStoreId}
          />
        ) : null}
        <Field
          label="Date"
          name="movementDate"
          type="date"
          required
          defaultValue={today}
          max={today}
          error={errors?.movementDate}
        />
        <Field
          label={kind === "adjustment" || kind === "write_off" ? "Reason" : "Reason (optional)"}
          name="reason"
          required={kind === "adjustment" || kind === "write_off"}
          maxLength={500}
          error={errors?.reason}
        />
      </div>
      {canOverride && out ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="override" className="size-4" />
          Take the store below zero (say why above)
        </label>
      ) : null}
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Recording…" className="sm:w-auto sm:self-start sm:px-5">
        Record
      </SubmitButton>
      <Saved state={state} testId="movement-recorded" />
    </form>
  );
}

/** A count of one store: what was found of each item it holds. */
export function CountForm({
  storeId,
  lines,
  today,
}: {
  storeId: string;
  lines: readonly { itemId: string; label: string; expected: string; expectedMilli: string }[];
  today: string;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(postCountAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Count the store"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="storeId" value={storeId} />
      <div className={GRID}>
        {lines.map((l) => (
          <div key={l.itemId} className="contents">
            {/* What the counter saw: the database refuses the count if stock moved since. */}
            <input type="hidden" name={`expected:${l.itemId}`} value={l.expectedMilli} />
            <Field
              label={l.label}
              name={`counted:${l.itemId}`}
              inputMode="decimal"
              maxLength={16}
              hint={`Recorded: ${l.expected}`}
            />
          </div>
        ))}
      </div>
      <div className={GRID}>
        <Field
          label="Counted on"
          name="countedOn"
          type="date"
          required
          defaultValue={today}
          max={today}
          error={errors?.countedOn}
        />
        <Field label="Note (optional)" name="note" maxLength={500} error={errors?.note} />
      </div>
      <p className="m-0 text-sm text-fg-muted">
        Leave an item blank to skip it. Each difference is posted as an adjustment at the average
        cost.
      </p>
      {state && !state.ok && (state.formError ?? errors?.lines) ? (
        <FormAlert message={state.formError ?? errors?.lines} />
      ) : null}
      <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
        Save the count
      </SubmitButton>
      <Saved state={state} />
    </form>
  );
}

/** Add a store at a site or office. */
export function AddStoreForm({
  sites,
  keepers,
}: {
  sites: readonly Option[];
  keepers: readonly Option[];
}) {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveStoreAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a store"
      className="flex flex-col gap-3"
    >
      <div className={GRID}>
        <Field label="Store name" name="name" required maxLength={80} error={errors?.name} />
        <SelectField
          label={say("{Site or office}")}
          name="siteId"
          placeholder="Choose where it is"
          required
          options={sites}
          error={errors?.siteId}
        />
        <SelectField
          label="Keeper (optional)"
          name="keeperMembershipId"
          placeholder="No keeper"
          options={keepers}
          error={errors?.keeperMembershipId}
        />
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add store
      </SubmitButton>
      <Saved state={state} />
    </form>
  );
}

/** Change a store's keeper, or archive or restore it. */
export function StoreSettingsForm({
  storeId,
  keeperMembershipId,
  archived,
  keepers,
}: {
  storeId: string;
  keeperMembershipId: string | null;
  archived: boolean;
  keepers: readonly Option[];
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveStoreAction, null);
  const [keeper, setKeeper] = useState(keeperMembershipId ?? "");
  return (
    <div className="flex flex-wrap items-end gap-3">
      <form
        action={formAction}
        onReset={keepForm(state)}
        className="flex flex-wrap items-end gap-2"
      >
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="clearKeeper" value={keeper === "" ? "yes" : "no"} />
        <SelectField
          label="Keeper"
          name="keeperMembershipId"
          value={keeper}
          onChange={(e) => setKeeper(e.target.value)}
          options={[{ value: "", label: "No keeper" }, ...keepers]}
        />
        <Button type="submit" variant="outline" size="sm">
          Save keeper
        </Button>
      </form>
      <form action={formAction} onReset={keepForm(state)}>
        <input type="hidden" name="storeId" value={storeId} />
        <input type="hidden" name="archived" value={archived ? "no" : "yes"} />
        <Button type="submit" variant="outline" size="sm">
          {archived ? "Restore" : "Archive"}
        </Button>
      </form>
      {state && !state.ok && state.formError ? (
        <span role="alert" className="text-xs font-medium">
          {state.formError}
        </span>
      ) : null}
      <Saved state={state} />
    </div>
  );
}

const UNIT_OPTIONS = STOCK_UNITS.map((u) => ({
  value: u,
  label: `${u[0]!.toUpperCase()}${u.slice(1)} (${STOCK_UNIT_LABELS[u]})`,
}));

/** Add an item. */
export function AddItemForm({ categories }: { categories: readonly Option[] }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveItemAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add an item"
      className="flex flex-col gap-3"
    >
      <div className={GRID}>
        <Field label="Item name" name="name" required maxLength={80} error={errors?.name} />
        <SelectField
          label="Unit"
          name="unit"
          defaultValue="piece"
          options={UNIT_OPTIONS}
          error={errors?.unit}
        />
        <Field
          label="Reorder level"
          name="reorderLevel"
          inputMode="decimal"
          defaultValue="0"
          maxLength={16}
          hint="Low stock at or below this; 0 never warns"
          error={errors?.reorderLevel}
        />
        <SelectField
          label="Kind"
          name="isEquipment"
          defaultValue="no"
          options={[
            { value: "no", label: "Consumable" },
            { value: "yes", label: "Equipment" },
          ]}
          error={errors?.isEquipment}
        />
        <SelectField
          label="Cost category (optional)"
          name="categoryId"
          placeholder="None"
          options={categories}
          hint="Equipment above ₦100,000 a unit goes to costs under it"
          error={errors?.categoryId}
        />
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add item
      </SubmitButton>
      <Saved state={state} />
    </form>
  );
}

/** Change an item's reorder level or cost category, or archive or restore it. */
export function ItemSettingsForm({
  itemId,
  reorderLevel,
  categoryId,
  archived,
  categories,
}: {
  itemId: string;
  reorderLevel: string;
  categoryId: string | null;
  archived: boolean;
  categories: readonly Option[];
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(saveItemAction, null);
  const [category, setCategory] = useState(categoryId ?? "");
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <div className="flex flex-col gap-2">
      <form
        action={formAction}
        onReset={keepForm(state)}
        className="flex flex-wrap items-end gap-2"
      >
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="clearCategory" value={category === "" ? "yes" : "no"} />
        <Field
          label="Reorder level"
          name="reorderLevel"
          inputMode="decimal"
          defaultValue={reorderLevel}
          maxLength={16}
          error={errors?.reorderLevel}
        />
        <SelectField
          label="Cost category"
          name="categoryId"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          options={[{ value: "", label: "None" }, ...categories]}
        />
        <Button type="submit" variant="outline" size="sm">
          Save
        </Button>
      </form>
      <form action={formAction} onReset={keepForm(state)}>
        <input type="hidden" name="itemId" value={itemId} />
        <input type="hidden" name="archived" value={archived ? "no" : "yes"} />
        <Button type="submit" variant="outline" size="sm">
          {archived ? "Restore" : "Archive"}
        </Button>
      </form>
      {state && !state.ok && state.formError ? (
        <span role="alert" className="text-xs font-medium">
          {state.formError}
        </span>
      ) : null}
      <Saved state={state} />
    </div>
  );
}

/** "Add the suggested items" for the company's industry. */
export function SeedItemsForm() {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(seedItemsAction, null);
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col items-start gap-2">
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:px-5">
        Add the suggested items
      </SubmitButton>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <Saved state={state} />
    </form>
  );
}
