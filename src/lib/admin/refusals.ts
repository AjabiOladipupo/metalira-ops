/**
 * Slice AP.1: what the admin portal says for each refusal the database gives (MLPA0 to MLPXA,
 * docs/ADMIN_PORTAL.md "Refusals"). Anything else gets one plain line, never the raw error.
 */

export const ADMIN_REFUSALS: Record<string, string> = {
  MLPA0: "Lira is never used in the admin portal.",
  MLPA1: "Your admin role can't do this, or your session needs a new sign-in.",
  MLPA2: "That address can't be an admin. Use a staff email address, not a worker app login.",
  MLPA3: "That login is already an admin.",
  MLPA4: "Another admin must change your own access.",
  MLPA5: "The last owner can't be removed or given another role.",
  MLPA6: "That login is not an admin.",
  MLPA7: "Choose a role: owner, support, billing or read only.",
  MLPA8: "A change or invite for this person is already waiting.",
  MLPA9: "That request is no longer waiting.",
  MLPAA: "A second, different admin must confirm this.",
  MLPAB: "Only the database owner adds the first admin.",
  MLPAC: "You belong to this company, so another admin must do this.",
  MLPAF: "That invite can no longer be used.",
  MLPAG: "This invite was sent 5 times. Cancel it and add the person again.",
  MLPAH: "You added 10 admins in the last 24 hours. Try again tomorrow.",
  MLPAI: "There is no company with that link.",
  // Slice AP.3: actions on a company.
  MLPAJ: "Give a reason: 3 to 500 characters, plain text, no account or ID numbers.",
  MLPAK:
    "That trial can't be extended: give 1 to 90 days, only before the company starts paying, and at most 365 days from the trial's start.",
  MLPAL: "You set up 20 companies in the last 24 hours. Try again tomorrow.",
  MLPAM: "That module change can't be made: it is already so, or Shifts and Payroll need People.",
  MLPAN: "The company is already suspended or banned, isn't, or is closing.",
  MLPAO:
    "That label can't be used: it is already on, not on, or there are already 10 custom labels.",
  MLPAP: "A note is 1 to 2,000 characters, with no account or ID numbers.",
  MLPAQ: "That payment isn't waiting for review.",
  MLPAR: "That invoice isn't this company's, or it already has a credit note.",
  MLPAS: "Check the new company's details: name, business type, owner, trial length and modules.",
  MLPAT:
    "No owner invite to send: the company has an owner, is banned, or the invite went 5 times today.",
  MLPAV: "A discount is 0% to 100%, and different from the one now.",
  MLPAW: "This company was suspended or lifted 6 times in 24 hours. Try again tomorrow.",
  // Slice AP.4: platform tools (the MLPA* range ends at MLPAZ; MLPX* follows).
  MLPAX:
    "Check the announcement: a title of 3 to 80 characters, a message of up to 500, plain text with no links or ID numbers, and an end within 90 days of the start.",
  MLPAY: "That feature switch can't be made: choose a feature, and it is already so.",
  MLPAZ:
    "Check the maintenance page: a plain-text message of 3 to 300 characters and an end time within 7 days, or it is already off.",
  MLPX1: "There are already 5 announcements live or scheduled. Withdraw one first.",
  MLPX2: "You exported the customer list 10 times in the last hour. Try again later.",
  MLPX3: "That announcement is already withdrawn or over.",
  // Slice AP.5: the support desk.
  MLPX4: "You looked up 60 people in the last hour. Try again later.",
  MLPX5: "Type an exact email address or staff ID.",
  MLPX6:
    "That person can't be changed from the support desk: they aren't in this company, it's a Metalira admin's login, or the fix doesn't apply to their kind of login.",
  MLPX7:
    "There is no invite support can send again: it expired (ask the company to send a new one), was accepted or cancelled, is for an owner, super admin, Admin, HR or Finance role (the company sends those), the person already signed up or has no email address, or the company is banned.",
  MLPX8: "Sign-in isn't locked.",
  MLPX9:
    "Sign-in was locked 3 times in 24 hours, so it stays locked until the worker sets a new PIN from an HR invite.",
  MLPXA:
    "A limit is reached: 30 fixes an hour for you; for one person 3 password links, 2 unlocks or 3 sign-outs a day; one worker invite a day for one worker; or the company's invite and email limits.",
};

/**
 * Slice AP.3: the database's own sentences, written for people, shown as they are for these codes
 * (9.4's plan checks, Shifts still on the roster, a credit note's invoice).
 */
const PASS_THROUGH = new Set(["MLSUA", "MLSU4", "MLMO3", "MLSU9"]);

/** A company action's refusal: the portal's line, or the database's own sentence for a few codes. */
export function companyActionMessage(error: { code?: string; message?: string } | null): string {
  if (error?.code && PASS_THROUGH.has(error.code) && error.message) return error.message;
  return adminRefusalMessage(error?.code);
}

export const ADMIN_SOMETHING_WRONG = "Something went wrong on our side. Try again in a minute.";

export function adminRefusalMessage(code: string | null | undefined): string {
  return (code && ADMIN_REFUSALS[code]) || ADMIN_SOMETHING_WRONG;
}
