import { FILTER_FIELD, FilterSelect } from "@/components/people-filters-form";
import { DAY_STATUSES, DAY_STATUS_LABELS, type DayFilters } from "@/lib/timesheet-day-filters";

/** Slice TS.2: the dates and the day status, at the top of the Timesheets filters. */
export function DayFilterFields({
  filters,
  period,
}: {
  filters: DayFilters;
  period: { start: string; end: string };
}) {
  return (
    <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor="timesheet-filter-from" className="text-[13px] font-medium">
          From
        </label>
        <input
          id="timesheet-filter-from"
          name="from"
          type="date"
          min={period.start}
          max={period.end}
          defaultValue={filters.from || period.start}
          className={FILTER_FIELD}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor="timesheet-filter-to" className="text-[13px] font-medium">
          To
        </label>
        <input
          id="timesheet-filter-to"
          name="to"
          type="date"
          min={period.start}
          max={period.end}
          defaultValue={filters.to || period.end}
          className={FILTER_FIELD}
        />
      </div>
      <FilterSelect
        name="day"
        label="Day status"
        value={filters.day}
        options={DAY_STATUSES.map((s) => ({ value: s, label: DAY_STATUS_LABELS[s] }))}
      />
    </div>
  );
}
