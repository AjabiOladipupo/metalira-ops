/** Slice AP.1: the admin portal's routes (docs/ADMIN_PORTAL.md). */
export const ADMIN_PATHS = {
  home: "/admin",
  signIn: "/admin/sign-in",
  enroll: "/admin/mfa/enroll",
  verify: "/admin/mfa/verify",
  join: "/admin/join",
  admins: "/admin/admins",
  activity: "/admin/activity",
  customers: "/admin/customers",
  newCompany: "/admin/customers/new",
  payments: "/admin/payments",
  // Slice AP.4.
  system: "/admin/system",
  announcements: "/admin/announcements",
  customersExport: "/admin/customers/export",
  // Slice AP.5.
  support: "/admin/support",
} as const;

/** The cookie that carries a join link's token through sign-in and the code step (30 minutes). */
export const ADMIN_JOIN_COOKIE = "ml_admin_join";
export const ADMIN_JOIN_COOKIE_MAX_AGE = 30 * 60;
