import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type SubscriptionNoticeKind =
  | "trial_ending"
  | "trial_ended"
  | "invoice"
  | "reminder_3"
  | "reminder_7"
  | "reminder_12"
  | "read_only"
  | "long_read_only"
  | "paid"
  | "plan_needs_change";

/**
 * Cancelling the plan (slice 11.16): sent straight to every owner when an owner cancels or undoes
 * it. Not claimed once per company like the notices above (a plan can be cancelled, undone and
 * cancelled again); the database allows 4 cancel changes a company a day, which bounds them.
 */
export type CancelNoticeKind = "cancel_requested" | "cancel_undone";

export type SubscriptionEmailKind = SubscriptionNoticeKind | CancelNoticeKind;

export type SubscriptionEmailProps = {
  kind: SubscriptionEmailKind;
  organisationName: string | null;
  /** "MLS-000012 for ₦49,000.00" style facts, already formatted. */
  invoiceNumber?: string;
  amount?: string;
  dueDate?: string;
  receiptNumber?: string;
  /** "13 Jan 2027": the trial's last day, or the day the company goes read-only. */
  date?: string;
  /** long_read_only: the plan was cancelled, so there is no invoice to pay (slice 11.16). */
  planCancelled?: boolean;
  /** Absolute URL of Settings > Your Metalira plan. */
  billingUrl: string;
  appUrl: string;
};

export function subscriptionSubject(
  kind: SubscriptionEmailKind,
  company: string | null,
  invoiceNumber?: string,
): string {
  const name = company ?? "Your company";
  switch (kind) {
    case "trial_ending":
      return `${name}'s ${APP_NAME} trial ends soon`;
    case "trial_ended":
      return `${name}'s ${APP_NAME} trial has ended`;
    case "invoice":
      return `${APP_NAME} invoice ${invoiceNumber ?? ""} for ${name}`.replace("  ", " ");
    case "reminder_3":
    case "reminder_7":
    case "reminder_12":
      return `Reminder: ${APP_NAME} invoice ${invoiceNumber ?? ""} is unpaid`.replace("  ", " ");
    case "read_only":
      return `${name}'s ${APP_NAME} account is read-only until paid`;
    case "long_read_only":
      return `${name}'s ${APP_NAME} account has been read-only for 12 months`;
    case "plan_needs_change":
      return `${name}: choose a plan with workers`;
    case "cancel_requested":
      return `${name}'s ${APP_NAME} plan is cancelled`;
    case "cancel_undone":
      return `${name}'s ${APP_NAME} plan carries on`;
    case "paid":
      return `Payment received: ${APP_NAME} receipt ${invoiceNumber ?? ""}`.replace("  ", " ");
  }
}

/**
 * Metalira's subscription emails to every owner of the company (slice 9.4; docs/SUBSCRIPTION_MODEL.md
 * "Missed payment, grace period and read-only"). Invoice numbers, amounts, dates and the company's
 * name only; the link opens Settings > Your Metalira plan, where the invoice is paid. Never a payment
 * link in the email itself.
 */
export function SubscriptionEmail(props: SubscriptionEmailProps) {
  const company = props.organisationName ?? "your company";
  const reason = `You received this email because you are an owner of ${company} in ${APP_NAME}.`;
  const preview = subscriptionSubject(props.kind, props.organisationName, props.invoiceNumber);
  const button = <EmailButton href={props.billingUrl}>Open your Metalira plan</EmailButton>;
  const what =
    props.invoiceNumber && props.amount
      ? `Invoice ${props.invoiceNumber} for ${props.amount}`
      : "Your invoice";

  let heading: string;
  let body: React.ReactNode;
  switch (props.kind) {
    case "trial_ending":
      heading = "Your trial ends soon";
      body = (
        <>
          <EmailText>
            {company}&apos;s trial ends on {props.date}. Choose a plan before then and everything
            keeps working.
          </EmailText>
          <EmailText muted>
            Without a plan the account goes read-only: nothing is deleted, workers keep clocking in
            and payroll already approved can still be released.
          </EmailText>
        </>
      );
      break;
    case "trial_ended":
      heading = "Your trial has ended";
      body = (
        <EmailText>
          No plan was chosen, so {company}&apos;s account is read-only. Nothing is deleted. Choose a
          plan and pay its first invoice to add people, run payroll and invoice clients again.
        </EmailText>
      );
      break;
    case "invoice":
      heading = "New invoice";
      body = (
        <EmailText>
          {what} is due on {props.dueDate}. An owner, super admin or Finance can pay it by card or
          transfer on Settings &gt; Your Metalira plan.
        </EmailText>
      );
      break;
    case "reminder_3":
    case "reminder_7":
    case "reminder_12":
      heading = "Invoice unpaid";
      body = (
        <>
          <EmailText>
            {what} was due on {props.dueDate} and is still unpaid. Everything keeps working until{" "}
            {props.date}.
          </EmailText>
          <EmailText muted>
            From that day the account is read-only until paid: nothing is deleted and workers keep
            clocking in.
          </EmailText>
        </>
      );
      break;
    case "read_only":
      heading = "Account read-only";
      body = (
        <>
          <EmailText>
            {what} is unpaid, so {company}&apos;s account is read-only until it is paid. Full access
            comes back within minutes of payment.
          </EmailText>
          <EmailText muted>
            Nothing is deleted. Workers keep clocking in, timesheets and leave can be approved,
            payroll already approved can be released, and every export works. New payroll runs,
            invoices, people, rota publishing, Lira and client emails wait for payment.
          </EmailText>
        </>
      );
      break;
    case "long_read_only":
      heading = "Read-only for 12 months";
      body = (
        <EmailText>
          {company}&apos;s account has been read-only for 12 months.{" "}
          {props.planCancelled
            ? "Your plan was cancelled. Choose a plan to start again. You can also download the full data export, or close the account, on Settings > Data and export."
            : "Pay the open invoice, download the full data export, or close the account on Settings > Data and export."}{" "}
          Nothing is deleted unless an owner closes the account.
        </EmailText>
      );
      break;
    case "plan_needs_change":
      heading = "Choose a plan with workers";
      body = (
        <EmailText>
          {company} chose the Services plan, which has no workers, but has active workers. The
          Services plan can&apos;t start. Choose Workforce, Operations or Complete, or end those
          workers&apos; employment first.
        </EmailText>
      );
      break;
    case "cancel_requested":
      heading = "The plan is cancelled";
      body = (
        <>
          <EmailText>
            An owner cancelled {company}&apos;s plan. You keep everything until {props.date}. After
            that the account is read-only until you choose a plan. Nothing is deleted.
          </EmailText>
          <EmailText muted>
            No refund for part of a period. To keep the plan, an owner can undo the cancel on
            Settings &gt; Your Metalira plan before then.
          </EmailText>
        </>
      );
      break;
    case "cancel_undone":
      heading = "The plan carries on";
      body = (
        <EmailText>
          An owner took back the cancel for {company}&apos;s plan. It carries on and renews as
          before.
        </EmailText>
      );
      break;
    case "paid":
      heading = "Payment received";
      body = (
        <EmailText>
          {what} is paid. Receipt {props.receiptNumber}. Thank you.
        </EmailText>
      );
      break;
  }
  return (
    <EmailLayout appUrl={props.appUrl} preview={preview} reason={reason}>
      <EmailHeading>{heading}</EmailHeading>
      {body}
      {button}
    </EmailLayout>
  );
}

export default SubscriptionEmail;
