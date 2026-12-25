/**
 * Slice 3.8: the columns a company may put in its own pension schedule for one pension fund
 * administrator. Only fields the app already holds. No administrator's layout is built in.
 * The list matches the database's check on `pension_file_layouts.columns`.
 */
export const PENSION_COLUMNS = [
  "staff_id",
  "name",
  "first_name",
  "last_name",
  "rsa_pin",
  "pfa_name",
  "month",
  "gross",
  "basic",
  "housing",
  "transport",
  "employee",
  "employer",
  "total",
] as const;

export type PensionColumn = (typeof PENSION_COLUMNS)[number];

/** The heading written in the file. */
export const PENSION_COLUMN_HEADINGS: Record<PensionColumn, string> = {
  staff_id: "Staff ID",
  name: "Name",
  first_name: "First name",
  last_name: "Last name",
  rsa_pin: "RSA PIN",
  pfa_name: "PFA",
  month: "Month",
  gross: "Gross pay (NGN)",
  basic: "Basic pay (NGN)",
  housing: "Housing (NGN)",
  transport: "Transport (NGN)",
  employee: "Employee (NGN)",
  employer: "Employer (NGN)",
  total: "Total (NGN)",
};

/** The standard pension file's columns, where a company's own layout starts. */
export const STANDARD_PENSION_COLUMNS: readonly PensionColumn[] = [
  "staff_id",
  "name",
  "rsa_pin",
  "employee",
  "employer",
  "total",
];

export function isPensionColumn(value: string): value is PensionColumn {
  return (PENSION_COLUMNS as readonly string[]).includes(value);
}
