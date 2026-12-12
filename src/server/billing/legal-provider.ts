import "server-only";

/**
 * The bank-account name lookup provider, named in the legal documents' sub-processor lists
 * (slice 9.3). Provider names stay in src/lib/payments/ and src/server/billing/ (CLAUDE.md stack
 * note), so the texts carry a placeholder and the server fills it in from here.
 */
export const PAYMENTS_PROVIDER_LEGAL_NAME = "Monnify (Moniepoint)";
