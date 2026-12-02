/**
 * The golden October 2026 work (fixtures/october-2026-golden.json "invoices") as unbilled inputs,
 * shared by the 6.1 unit tests:
 * - Coastline: 22 day shifts × ₦12,500 + 20 night shifts × ₦15,000 + 12 h night overtime at
 *   ₦1,875 an hour = ₦597,500 (the plan's worked check of INV-0412).
 * - Marina: 152 approved hours (19 days of 8 h) × ₦2,750 an hour = ₦418,000.
 * - Greenfield: 33 day shifts × ₦12,000 = ₦396,000, and 2 night shifts with no rate line (held
 *   out, not priced).
 */
import type { UnbilledInputs, UnbilledUnit } from "@/lib/billing/unbilled";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const IDS = {
  coastline: id(1),
  marina: id(2),
  greenfield: id(3),
  cContract: id(11),
  mContract: id(12),
  gContract: id(13),
  cSite: id(21),
  mSite: id(22),
  gSite: id(23),
  cCard: id(31),
  mCard: id(32),
  gCard: id(33),
};

let next = 1000;
function units(
  contractId: string,
  siteId: string,
  count: number,
  base: Partial<UnbilledUnit>,
  firstDay = 1,
): UnbilledUnit[] {
  return Array.from({ length: count }, (_, i) => ({
    id: id((next += 1)),
    contractId,
    siteId,
    kind: "shift_post" as const,
    workDate: `2026-10-${String(((firstDay - 1 + i) % 31) + 1).padStart(2, "0")}`,
    unit: "shift" as const,
    quantityMinutes: 720,
    otMinutes: 0,
    quantity: null,
    role: "Guard",
    band: "Day",
    ...base,
  }));
}

const contract = (
  idValue: string,
  clientId: string,
  clientName: string,
  siteId: string,
  siteName: string,
) => ({
  id: idValue,
  clientId,
  clientName,
  clientTax: { deductsWht: "expected" as const, withholdsVat: false },
  reference: `CTR-${idValue.slice(-4)}`,
  name: `${clientName} guarding`,
  type: "manned_post" as const,
  billingFrequency: "monthly" as const,
  startDate: "2026-09-01",
  goLiveDate: "2026-09-01",
  endDate: null,
  vatApplies: true,
  vatTreatment: "standard" as const,
  sites: [{ id: siteId, name: siteName }],
  billedRanges: [] as { from: string; to: string }[],
});

export function goldenInputs(): UnbilledInputs {
  next = 1000;
  const night: Partial<UnbilledUnit> = { band: "Night" };
  return {
    today: "2026-11-12",
    vat: { registered: true, registeredFrom: null, rateBps: 750 },
    contracts: [
      contract(IDS.cContract, IDS.coastline, "Coastline Logistics", IDS.cSite, "Apapa Warehouse 3"),
      contract(IDS.mContract, IDS.marina, "Marina Towers", IDS.mSite, "Marina Tower A"),
      contract(IDS.gContract, IDS.greenfield, "Greenfield Estates", IDS.gSite, "Lekki Gate B"),
    ],
    rateCards: [
      {
        id: IDS.cCard,
        contractId: IDS.cContract,
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        lines: [
          {
            id: id(41),
            role: "Guard",
            band: "Day",
            unit: "shift",
            rateKobo: 1_250_000n,
            otRateKobo: null,
            currency: "NGN",
            otMultiplierBps: null,
            serviceType: "services",
            whtRateBps: 200,
          },
          {
            id: id(42),
            role: "Guard",
            band: "Night",
            unit: "shift",
            rateKobo: 1_500_000n,
            otRateKobo: 187_500n,
            currency: "NGN",
            otMultiplierBps: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
      {
        id: IDS.mCard,
        contractId: IDS.mContract,
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        lines: [
          {
            id: id(43),
            role: "Cleaner",
            band: "standard",
            unit: "hour",
            rateKobo: 275_000n,
            otRateKobo: null,
            currency: "NGN",
            otMultiplierBps: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
      {
        id: IDS.gCard,
        contractId: IDS.gContract,
        effectiveFrom: "2026-09-01",
        effectiveTo: null,
        lines: [
          {
            id: id(44),
            role: "Guard",
            band: "Day",
            unit: "shift",
            rateKobo: 1_200_000n,
            otRateKobo: null,
            currency: "NGN",
            otMultiplierBps: null,
            serviceType: "services",
            whtRateBps: 200,
          },
        ],
      },
    ],
    units: [
      ...units(IDS.cContract, IDS.cSite, 22, {}),
      // 20 nights; the first 6 carry 2 h overtime each (12 h).
      ...units(IDS.cContract, IDS.cSite, 6, { ...night, otMinutes: 120 }),
      ...units(IDS.cContract, IDS.cSite, 14, night, 7),
      ...units(IDS.mContract, IDS.mSite, 19, {
        role: "Cleaner",
        band: "standard",
        unit: "hour",
        quantityMinutes: 480,
      }),
      ...units(IDS.gContract, IDS.gSite, 33, {}),
      ...units(IDS.gContract, IDS.gSite, 2, night, 14),
    ],
    pending: [],
  };
}
