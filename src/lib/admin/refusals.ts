/**
 * Slice AP.1: what the admin portal says for each refusal the database gives (MLPA0 to MLPAI,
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
};

export const ADMIN_SOMETHING_WRONG = "Something went wrong on our side. Try again in a minute.";

export function adminRefusalMessage(code: string | null | undefined): string {
  return (code && ADMIN_REFUSALS[code]) || ADMIN_SOMETHING_WRONG;
}
