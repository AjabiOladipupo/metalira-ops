import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type TwoStepEmailKind =
  | "on"
  | "off"
  | "device_added"
  | "device_removed"
  | "reset"
  | "support_reset"
  | "locked"
  | "support_confirm"
  | "support_waiting"
  | "email_code"
  | "rule_relaxed"
  | "portal_removed";

export type TwoStepEmailProps = {
  kind: TwoStepEmailKind;
  /** The person whose sign-in it is reads "you"; an owner of their company reads the name. */
  toPerson: boolean;
  /** Null when the name can't be put in an email safely. */
  personName: string | null;
  /** A date and time, already formatted in Lagos time (locked: until; support_waiting: when). */
  at?: string | undefined;
  /** support_confirm and support_waiting only. Neither signs anybody in nor skips the code. */
  link?: string | undefined;
  /** email_code only: 8 digits that prove the address. They sign nobody in and stand in for no phone code. */
  emailCode?: string | undefined;
  appUrl: string;
};

const someone = (name: string | null) => name ?? "One of your managers";

export function twoStepSubject({
  kind,
  toPerson,
  personName,
}: Pick<TwoStepEmailProps, "kind" | "toPerson" | "personName">): string {
  const who = toPerson ? "Your" : personName ? `${personName}'s` : "A manager's";
  switch (kind) {
    case "on":
      return toPerson
        ? "Two-step sign-in is on"
        : `${personName ?? "A manager"} turned on two-step sign-in`;
    case "off":
      return "Two-step sign-in is off";
    case "device_added":
      return "A phone app was added to your two-step sign-in";
    case "device_removed":
      return "A phone app was removed from your two-step sign-in";
    case "reset":
    case "support_reset":
      return `${who} two-step sign-in was reset`;
    case "locked":
      return `${who} sign-in was locked after 5 wrong codes`;
    case "support_confirm":
      return "Confirm: reset your two-step sign-in";
    case "support_waiting":
      return `${who} two-step sign-in will be reset in 3 days`;
    case "email_code":
      return "Your code to turn on two-step sign-in";
    case "rule_relaxed":
      return "Fewer managers now have to use two-step sign-in";
    case "portal_removed":
      return "Your phone app was removed from your login";
  }
}

const NOT_YOU =
  "If this wasn't you, change your password now, sign out everywhere, and tell an owner of your company.";

function body({ kind, toPerson, personName, at }: TwoStepEmailProps): string[] {
  const name = someone(personName);
  switch (kind) {
    case "on":
      if (!toPerson) {
        return [
          `${name} set it up on their phone, because your company asks for it. They confirmed it from their own email first.`,
          `If ${personName ?? "they"} says it wasn't them, reset it in Settings, Team, and ask them to change their password.`,
        ];
      }
      return [
        "From now on, after your password, Google or an email link, you type a 6-digit code from the app on your phone. Your other sign-ins were ended.",
        "Add a spare phone app in Settings, Your account, so a lost phone doesn't lock you out.",
        NOT_YOU,
      ];
    case "off":
      return ["You sign in without a code again. Your password alone opens the app.", NOT_YOU];
    case "device_added":
      return ["The codes of either phone app now work when you sign in.", NOT_YOU];
    case "device_removed":
      return ["Its codes don't work any more. Your other phone app still does.", NOT_YOU];
    case "reset":
      return toPerson
        ? [
            "An owner or super admin of your company took it off and signed you out everywhere. Sign in with your password, then set it up again in Settings, Your account.",
            "If you didn't ask for this, tell an owner of your company now and change your password.",
          ]
        : [
            `Someone in your company took it off, because ${name} couldn't type a code. Their password alone opens the app until they set it up again.`,
            "Settings, Change history says who did it and why. If nobody should have, ask them to change their password.",
          ];
    case "support_reset":
      return toPerson
        ? [
            "The 3 days are over, so it is off and you are signed out everywhere. Sign in with your password, then set it up again in Settings, Your account.",
            "For 14 days you can't change the company's bank account on your own.",
          ]
        : [
            `Metalira support took it off after ${name} asked and confirmed it by email 3 days ago. Their password alone opens the app until they set it up again.`,
          ];
    case "locked":
      return toPerson
        ? [
            `Someone who got past your password typed 5 wrong codes in 15 minutes. The code step is locked until ${at}. Anywhere you are signed in already keeps working.`,
            "If it was you, check that your phone sets its time automatically, wait, and sign in again. If it wasn't, somebody knows your password: change it now.",
          ]
        : [
            `Someone who got past ${name}'s password typed 5 wrong codes in 15 minutes. The code step is locked until ${at}.`,
            `Ask ${personName ?? "your managers"} if it was them. If not, their password is known to somebody: they should change it now.`,
          ];
    case "support_confirm":
      return [
        "You told Metalira support that you can't type a code, and nobody else in your company can reset it. Press the button to confirm it is you.",
        "Nothing changes for 3 days after that, and the next email has a link that stops it. This link works for 24 hours.",
        "If you didn't ask for this, don't press it. Nothing will change.",
      ];
    case "support_waiting":
      if (!toPerson) {
        return [
          `${name} can't type a code, asked Metalira support for help, and confirmed it from their email. On ${at} their two-step sign-in comes off, and their password alone opens the app until they set it up again.`,
          `If ${personName ?? "they"} didn't ask for this, somebody can read their email. Tell them now: the link in their own email stops it, and so does Metalira support.`,
        ];
      }
      return [
        `You confirmed it. On ${at} two-step sign-in comes off and you can sign in with your password.`,
        "Found your phone, or didn't ask for this? Press the button to stop it.",
        "If you didn't ask for it, somebody can read your email: change your email password and your Metalira Ops password.",
      ];
    case "email_code":
      return [
        "Type this code on the page where you are turning on two-step sign-in. It works for 30 minutes, only there, and signs nobody in.",
        "If you didn't ask for it, somebody is signed in with your password. Don't give this code to anyone, and change your password now.",
      ];
    case "rule_relaxed":
      return [
        "An owner changed who has to use two-step sign-in at your company, and it now asks fewer people. Those who have it on keep it.",
        "Settings, Change history says who did it. If nobody should have, set it again in Settings, Team.",
      ];
    case "portal_removed":
      return [
        "It was for Metalira's own portal, and your access there changed. You are signed out; sign in to Metalira Ops as before.",
        NOT_YOU,
      ];
  }
}

const BUTTON: Partial<Record<TwoStepEmailKind, string>> = {
  support_confirm: "Confirm the reset",
  support_waiting: "Stop the reset",
};

/** Slice 2.6a: every email about two-step sign-in. None ever holds a code or a way round it. */
export function TwoStepEmail(props: TwoStepEmailProps) {
  const lines = body(props);
  const button = BUTTON[props.kind];
  return (
    <EmailLayout
      appUrl={props.appUrl}
      preview={lines[0] ?? ""}
      reason={
        props.toPerson
          ? "You received this email because it is about your own sign-in to Metalira Ops."
          : "You received this email because you are an owner of the company this manager works for."
      }
    >
      <EmailHeading>{twoStepSubject(props)}</EmailHeading>
      {lines.map((line) => (
        <EmailText key={line}>{line}</EmailText>
      ))}
      {props.kind === "email_code" && props.emailCode ? (
        <EmailHeading>{`${props.emailCode.slice(0, 4)} ${props.emailCode.slice(4)}`}</EmailHeading>
      ) : null}
      {button && props.link ? <EmailButton href={props.link}>{button}</EmailButton> : null}
    </EmailLayout>
  );
}

export default TwoStepEmail;
