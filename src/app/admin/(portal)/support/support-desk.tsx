"use client";

import { useActionState } from "react";

import { Field, SubmitButton } from "@/components/form";
import { AREA_LABELS, isAppArea } from "@/lib/access";
import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import {
  MANAGER_STATUS_LABELS,
  noticeKindLabel,
  SUPPORT_PASSWORD_LINK_CONFIRM,
  WORKER_INVITE_STATE_LABELS,
} from "@/lib/admin/support";
import { formatDateTime } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import { PUNCH_FLAG_LABELS, type PunchFlag } from "@/lib/punches/flags";
import { isRole, ROLE_LABELS } from "@/lib/roles";
import {
  findPersonAction,
  resendManagerInviteAction,
  resendWorkerInviteAction,
  sendPasswordLinkAction,
  signOutEverywhereAction,
  startTwoStepResetAction,
  unlockPinAction,
  unlockSignInAction,
  type SupportFindState,
} from "@/server/admin/support-actions";
import type { SupportPerson } from "@/server/admin/support-schemas";

import { ActionForm, ReasonField } from "../customers/[id]/customer-actions";

/**
 * Slice AP.5: the support desk's search and result card. Only the person's name, email, roles and
 * areas and their sign-in status are shown; every fix asks again and needs a reason, and is logged
 * in the platform log and the company's own audit log as "Metalira support".
 */

function when(at: string | null | undefined, never = "Never"): string {
  return at ? formatDateTime(at) : never;
}

function Dl({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-fg-muted">{term}</dt>
          <dd className="m-0 min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid={testId}
    >
      <h3 className="m-0 type-h3">{title}</h3>
      {children}
    </section>
  );
}

function roleList(roles: readonly string[], custom: string | null): string {
  const names = roles.map((r) => (isRole(r) ? ROLE_LABELS[r] : r));
  return custom ? `${custom} (${names.join(", ") || "no built-in roles"})` : names.join(", ");
}

function areaList(areas: readonly string[] | null): string {
  if (areas === null) return "Every area of their role";
  if (areas.length === 0) return "None";
  return areas.map((a) => (isAppArea(a) ? AREA_LABELS[a] : a)).join(", ");
}

function flagList(flags: readonly string[]): string {
  return flags.map((f) => PUNCH_FLAG_LABELS[f as PunchFlag] ?? f).join(", ");
}

function Fix({
  action,
  organisationId,
  fields,
  submit,
  pending,
  confirm,
  testId,
}: {
  action: Parameters<typeof ActionForm>[0]["action"];
  organisationId: string;
  fields: Record<string, string>;
  submit: string;
  pending: string;
  confirm: string;
  testId: string;
}) {
  return (
    <details className="rounded-lg border border-line px-3 py-2" data-testid={testId}>
      <summary className="cursor-pointer text-sm font-semibold">{submit}</summary>
      <div className="pt-3">
        <ActionForm
          action={action}
          organisationId={organisationId}
          submit={submit}
          pending={pending}
          confirm={confirm}
        >
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <ReasonField hint="Kept in the platform log. The company's log shows Metalira support." />
        </ActionForm>
      </div>
    </details>
  );
}

function ManagerCard({
  person,
  organisationId,
}: {
  person: SupportPerson;
  organisationId: string;
}) {
  const m = person.manager!;
  const locked = m.sign_in_locked_until !== null;
  return (
    <Section title="Manager login" testId="support-manager">
      <Dl
        items={[
          ["Roles", roleList(m.roles, m.custom_role)],
          ["Areas", areaList(m.areas)],
          ["Status", MANAGER_STATUS_LABELS[m.status] ?? m.status],
          ["Member since", when(m.member_since)],
          ["Last sign-in", when(m.last_sign_in_at)],
          [
            "Password sign-in",
            locked
              ? `Locked after 10 wrong passwords, until ${when(m.sign_in_locked_until)}`
              : `Not locked${m.failed_sign_ins_15m > 0 ? ` (${m.failed_sign_ins_15m} wrong in 15 minutes)` : ""}`,
          ],
        ]}
      />
      <div className="flex flex-col gap-2">
        <Fix
          action={sendPasswordLinkAction}
          organisationId={organisationId}
          fields={{ userId: m.user_id }}
          submit="Send a password link"
          pending="Sending…"
          confirm={SUPPORT_PASSWORD_LINK_CONFIRM}
          testId="support-fix-reset"
        />
        {locked ? (
          <Fix
            action={unlockSignInAction}
            organisationId={organisationId}
            fields={{ userId: m.user_id }}
            submit="Unlock sign-in"
            pending="Unlocking…"
            confirm="Lift the sign-in lock now? The person is emailed about it."
            testId="support-fix-unlock-sign-in"
          />
        ) : null}
        <Fix
          action={signOutEverywhereAction}
          organisationId={organisationId}
          fields={{ userId: m.user_id }}
          submit="Sign out everywhere"
          pending="Signing out…"
          confirm="End every session of this login, on every device? Sign in with Google stays off for it until they turn it back on in Settings > Your account with their password. The person is emailed about it."
          testId="support-fix-sign-out"
        />
        <Fix
          action={startTwoStepResetAction}
          organisationId={organisationId}
          fields={{ userId: m.user_id }}
          submit="Lost phone: reset two-step sign-in"
          pending="Starting…"
          confirm="Only when nobody in the company can do it (the only owner, or someone who manages more than one company). We email the person a link; nothing changes unless they confirm it, and then only after 3 days."
          testId="support-fix-two-step"
        />
      </div>
    </Section>
  );
}

function InviteCard({ person, organisationId }: { person: SupportPerson; organisationId: string }) {
  const i = person.invite!;
  return (
    <Section title="Manager invite" testId="support-invite">
      <Dl
        items={[
          ["Status", i.expired ? "Invited, link expired" : "Invited, not signed up yet"],
          ["Role", i.custom_role ?? (isRole(i.role) ? ROLE_LABELS[i.role] : i.role)],
          ["Sent", when(i.sent_at)],
          [i.expired ? "Expired" : "Works until", when(i.expires_at)],
        ]}
      />
      {i.can_resend ? (
        <Fix
          action={resendManagerInviteAction}
          organisationId={organisationId}
          fields={{ inviteId: i.invite_id }}
          submit="Send the invite again"
          pending="Sending…"
          confirm="Email a new invite link? The old link stops once the email has gone."
          testId="support-fix-resend-invite"
        />
      ) : (
        <p className="m-0 text-sm text-fg-muted" data-testid="support-invite-not-resendable">
          {i.expired
            ? "The link expired. Ask the company to send a new one."
            : "Support delivers again only a pending link for a team role. Owner, super admin, Admin, HR and Finance invites are sent again by the company."}
        </p>
      )}
    </Section>
  );
}

function WorkerCard({ person, organisationId }: { person: SupportPerson; organisationId: string }) {
  const w = person.worker!;
  const pin = !w.pin_set
    ? "No PIN set yet"
    : w.pin_held
      ? "Held after 3 lockouts in 24 hours: needs a new PIN from an HR invite"
      : w.pin_locked_until
        ? `Locked after 5 wrong PINs, until ${when(w.pin_locked_until)}`
        : `Set ${when(w.pin_set_at)}`;
  return (
    <Section title="Worker" testId="support-worker">
      <Dl
        items={[
          ["Staff ID", w.staff_id],
          ["Employment", w.status === "active" ? "Active" : "Left"],
          ["PIN", pin],
          ["Last app sign-in", when(w.last_app_sign_in_at)],
          [
            "Last clock-in",
            w.last_clock_in_at
              ? `${when(w.last_clock_in_at)}${w.last_clock_in_site ? `, ${w.last_clock_in_site}` : ""}`
              : "Never",
          ],
          [
            "Invite",
            w.invite
              ? `${WORKER_INVITE_STATE_LABELS[w.invite.state] ?? w.invite.state}, sent ${when(w.invite.sent_at)}`
              : "Never invited",
          ],
          ["Lockouts in 7 days", String(w.lockouts_7d)],
        ]}
      />
      <div className="flex flex-col gap-1.5">
        <h4 className="m-0 text-sm font-semibold">Notices read</h4>
        {w.notices.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">None yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {w.notices.map((n) => (
              <li key={n.kind}>
                {noticeKindLabel(n.kind)} {n.version}, read {when(n.read_at)}
                {n.withdrawn_at ? `, switched off ${when(n.withdrawn_at)}` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <h4 className="m-0 text-sm font-semibold">Clock-in flags in 7 days</h4>
        <p className="m-0 text-xs text-fg-muted">
          A refused clock-in isn&apos;t kept, so these are the flags on the clock-ins that went
          through. Codes only: no location.
        </p>
        {w.recent_flags.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">None.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm" data-testid="support-flags">
            {w.recent_flags.map((f) => (
              <li key={`${f.at}-${f.kind}`}>
                {when(f.at)} {f.kind === "in" ? "in" : "out"}: {flagList(f.flags)}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {w.pin_locked_until && !w.pin_held ? (
          <Fix
            action={unlockPinAction}
            organisationId={organisationId}
            fields={{ workerId: w.worker_id }}
            submit="Unlock PIN sign-in"
            pending="Unlocking…"
            confirm="Lift the PIN lock now, as Unlock sign-in on the worker page does?"
            testId="support-fix-unlock-pin"
          />
        ) : null}
        {w.can_resend_invite ? (
          <Fix
            action={resendWorkerInviteAction}
            organisationId={organisationId}
            fields={{ workerId: w.worker_id }}
            submit="Send the worker app invite again"
            pending="Sending…"
            confirm="Email the worker a new invite link? Their open link stops once the email has gone. One resend a worker a day."
            testId="support-fix-resend-worker-invite"
          />
        ) : null}
        {w.login_user_id && !person.manager ? (
          <Fix
            action={signOutEverywhereAction}
            organisationId={organisationId}
            fields={{ userId: w.login_user_id }}
            submit="Sign out of the worker app everywhere"
            pending="Signing out…"
            confirm="End every session of this worker app login?"
            testId="support-fix-sign-out-worker"
          />
        ) : null}
      </div>
    </Section>
  );
}

function PersonCard({ person, organisationId }: { person: SupportPerson; organisationId: string }) {
  if (person.refused) {
    return (
      <p role="alert" className="m-0 text-sm" data-testid="support-person-refused">
        {ADMIN_REFUSALS[person.refused]}
      </p>
    );
  }
  if (!person.found) {
    return (
      <p
        role="status"
        className="m-0 rounded-lg border border-line bg-surface px-3 py-2 text-sm"
        data-testid="support-not-found"
      >
        Nobody in this company has that {person.by === "email" ? "email address" : "staff ID"}. It
        must match exactly.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="support-person">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 type-h2">{person.name ?? "No name given"}</h2>
        <span className="text-sm break-all text-fg-muted">
          {person.email ?? "No email address"}
        </span>
      </div>
      {person.manager ? <ManagerCard person={person} organisationId={organisationId} /> : null}
      {person.invite ? <InviteCard person={person} organisationId={organisationId} /> : null}
      {person.worker ? <WorkerCard person={person} organisationId={organisationId} /> : null}
    </div>
  );
}

export function SupportDesk({ organisationId }: { organisationId: string }) {
  const [state, action] = useActionState<SupportFindState, FormData>(findPersonAction, null);
  return (
    <div className="flex flex-col gap-5">
      <form
        action={action}
        onReset={keepForm(state)}
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        data-testid="support-search"
      >
        <input type="hidden" name="organisationId" value={organisationId} />
        <Field
          label="Email address or staff ID"
          name="query"
          required
          maxLength={320}
          autoComplete="off"
          defaultValue={state?.query ?? ""}
          hint="Exact match, in this company only. Each look-up is logged."
          className="min-w-0 flex-1"
        />
        <SubmitButton pendingLabel="Looking…" className="w-auto self-start px-5 sm:self-end">
          Look up
        </SubmitButton>
      </form>
      {state && !state.ok ? (
        <p role="alert" className="m-0 text-sm" data-testid="support-refused">
          {state.message}
        </p>
      ) : null}
      {state && state.ok ? (
        <PersonCard key={`${state.query}`} person={state.person} organisationId={organisationId} />
      ) : null}
    </div>
  );
}
