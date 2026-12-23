"use client";

import { useSay } from "@/components/words";
import Link from "next/link";
import { useActionState, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { Status } from "@/components/status";
import { addDays, formatDate } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import { describeValues, type PostVersion, type RequirementInput } from "@/lib/live-changes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  addOfficePostAction,
  cancelOfficeChangeAction,
  changeOfficePostAction,
  closeOfficePostAction,
} from "@/server/sites/office-posts-actions";

import { RequirementFields } from "../../../clients/_components/live-change-forms";

/**
 * Settings > Offices > an office > Posts (slice HO.2): the office's non-billable posts ("Front
 * desk") with their days, hours and people. Owner, admin, ops_manager and HR add a post, change
 * its hours from a date, close it, or cancel a change that hasn't started. The database checks
 * every rule again. Office posts are rostered on the Roster screen and are never billed.
 */

export interface OfficePostView {
  id: string;
  name: string;
  status: "open" | "closed";
  openedOn: string;
  closedOn: string | null;
  current: PostVersion | null;
  next: PostVersion | null;
}

const BLANK: RequirementInput = {
  days: ["1", "2", "3", "4", "5"],
  startTime: "08:00",
  endTime: "17:00",
  requiredCount: "1",
};

function inputOf(version: PostVersion | null): RequirementInput {
  if (!version) return BLANK;
  return {
    days: version.daysOfWeek.map(String),
    startTime: version.startTime.slice(0, 5),
    endTime: version.endTime.slice(0, 5),
    requiredCount: String(version.requiredCount),
  };
}

function Message({ state }: { state: CompanyFormState }) {
  if (state?.ok && state.message) {
    return (
      <p className="m-0 text-sm" role="status">
        {state.message}
      </p>
    );
  }
  return <FormAlert message={state && !state.ok ? state.formError : undefined} />;
}

function AddPostForm({ siteId, today }: { siteId: string; today: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(addOfficePostAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [input, setInput] = useState<RequirementInput>(BLANK);
  return (
    <details className="rounded-xl border border-line p-4 sm:p-5" data-testid="office-post-add">
      <summary className="cursor-pointer text-[15px] font-medium">Add a post</summary>
      <form action={action} onReset={keepForm(state)} className="mt-4 flex flex-col gap-4">
        <input type="hidden" name="siteId" value={siteId} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4">
          <Field
            label="Post"
            name="name"
            placeholder="Front desk"
            maxLength={80}
            defaultValue={state?.values?.name ?? ""}
            error={errors?.name}
          />
          <Field
            label="Starts on"
            name="from"
            type="date"
            min={today}
            defaultValue={state?.values?.from ?? today}
            error={errors?.from}
          />
        </div>
        <RequirementFields value={input} onChange={setInput} errors={errors} />
        <Message state={state} />
        <div className="border-t border-line pt-4">
          <SubmitButton pendingLabel="Adding…" className="w-auto px-5">
            Add post
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}

function ChangeForm({
  siteId,
  post,
  today,
}: {
  siteId: string;
  post: OfficePostView;
  today: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(changeOfficePostAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const [input, setInput] = useState<RequirementInput>(inputOf(post.next ?? post.current));
  const tomorrow = addDays(today, 1);
  const earliest = post.openedOn > tomorrow ? post.openedOn : tomorrow;
  return (
    <details className="rounded-lg border border-line p-3" data-testid="office-post-change">
      <summary className="cursor-pointer text-sm font-medium">Change hours from a date</summary>
      <form action={action} onReset={keepForm(state)} className="mt-3 flex flex-col gap-4">
        <input type="hidden" name="siteId" value={siteId} />
        <input type="hidden" name="postId" value={post.id} />
        <Field
          label="From"
          name="from"
          type="date"
          min={earliest}
          defaultValue={state?.values?.from ?? earliest}
          hint="Tomorrow at the earliest. Shifts already on the rota before then stay as they are."
          error={errors?.from}
        />
        <RequirementFields value={input} onChange={setInput} errors={errors} />
        <Message state={state} />
        <div>
          <SubmitButton pendingLabel="Saving…" className="w-auto px-5">
            Save change
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}

function CloseForm({
  siteId,
  post,
  today,
}: {
  siteId: string;
  post: OfficePostView;
  today: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(closeOfficePostAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <details className="rounded-lg border border-line p-3" data-testid="office-post-close">
      <summary className="cursor-pointer text-sm font-medium">
        {post.closedOn ? "Close sooner" : "Close post"}
      </summary>
      <form action={action} onReset={keepForm(state)} className="mt-3 flex flex-col gap-4">
        <input type="hidden" name="siteId" value={siteId} />
        <input type="hidden" name="postId" value={post.id} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4">
          <Field
            label="Last day staffed"
            name="lastDay"
            type="date"
            min={today}
            defaultValue={state?.values?.lastDay ?? today}
            error={errors?.lastDay}
          />
          <Field
            label="Why"
            name="reason"
            maxLength={500}
            placeholder="Reception moved to the main entrance"
            defaultValue={state?.values?.reason ?? ""}
            error={errors?.reason}
          />
        </div>
        <Message state={state} />
        <div>
          <SubmitButton pendingLabel="Closing…" className="w-auto px-5">
            Close post
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}

function CancelChange({ siteId, version }: { siteId: string; version: PostVersion }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    cancelOfficeChangeAction,
    null,
  );
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="siteId" value={siteId} />
      <input type="hidden" name="requirementId" value={version.id} />
      <Message state={state} />
      <div>
        <SubmitButton pendingLabel="Cancelling…" className="w-auto px-4">
          Cancel this change
        </SubmitButton>
      </div>
    </form>
  );
}

function PostRow({
  siteId,
  post,
  today,
  canEdit,
  billing,
}: {
  siteId: string;
  post: OfficePostView;
  today: string;
  canEdit: boolean;
  billing: boolean;
}) {
  const closed = post.closedOn !== null && post.closedOn < today;
  const starts = post.openedOn > today;
  const nextIsChange = post.next !== null && post.next.effectiveFrom > post.openedOn;
  return (
    <li className="flex flex-col gap-3 py-4" data-testid="office-post-row">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-base font-semibold break-words">{post.name}</span>
        {closed ? (
          <Status tone="pending">Closed</Status>
        ) : post.closedOn ? (
          <Status tone="partial">Last day {formatDate(post.closedOn)}</Status>
        ) : starts ? (
          <Status tone="pending">Starts {formatDate(post.openedOn)}</Status>
        ) : (
          <Status tone="done">Open</Status>
        )}
      </div>
      <p className="m-0 text-sm tabular-nums" data-testid="office-post-hours">
        {post.current
          ? describeValues(post.current)
          : post.next
            ? describeValues(post.next)
            : "No hours set"}{" "}
        {billing ? <span className="text-fg-muted">· not billed</span> : null}
      </p>
      {nextIsChange && post.next ? (
        <div className="flex flex-col gap-2 rounded-lg bg-surface px-3 py-2.5 text-sm">
          <span>
            From {formatDate(post.next.effectiveFrom)}: {describeValues(post.next)}
          </span>
          {canEdit ? <CancelChange siteId={siteId} version={post.next} /> : null}
        </div>
      ) : null}
      {canEdit && !closed ? (
        <div className="flex flex-col gap-2">
          <ChangeForm siteId={siteId} post={post} today={today} />
          <CloseForm siteId={siteId} post={post} today={today} />
        </div>
      ) : null}
    </li>
  );
}

export function OfficePosts({
  siteId,
  posts,
  today,
  canEdit,
  billing = true,
}: {
  siteId: string;
  posts: readonly OfficePostView[];
  today: string;
  canEdit: boolean;
  /** Slice 12.0: false while Clients and billing is off, when "not billed" says nothing. */
  billing?: boolean;
}) {
  const say = useSay();
  return (
    <div className="flex flex-col gap-4" data-testid="office-posts">
      {posts.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {say("No posts yet. {Staff} here clock in without a shift until you add one.")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {posts.map((post) => (
            <PostRow
              key={post.id}
              siteId={siteId}
              post={post}
              today={today}
              canEdit={canEdit}
              billing={billing}
            />
          ))}
        </ul>
      )}
      {/* 12.8: the next step from here, once there is something to fill. */}
      {posts.some((p) => p.closedOn === null) ? (
        <Link href={`/app/roster?site=${siteId}`} className="w-fit text-sm">
          Next: put people on the rota
        </Link>
      ) : null}
      {canEdit ? <AddPostForm siteId={siteId} today={today} /> : null}
    </div>
  );
}
