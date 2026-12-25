import type { Member } from "@tracker/core";
import Field from "@/ui/Field";
import {
  ALL,
  countPanelFilters,
  NO_PANEL_FILTERS,
  type AdvancedFilters,
  type CriticSourceFilter,
  type LibraryFilters,
} from "./filters";

type TextFilter = { [K in keyof AdvancedFilters]: AdvancedFilters[K] extends string ? K : never }[keyof AdvancedFilters];
type FlagFilter = "requirePrice" | "requireTTB" | "requireScore";

const LIMITS: Array<{ key: TextFilter; label: string; type: "number" | "date"; max?: number }> = [
  { key: "priceMin", label: "Lowest price", type: "number" },
  { key: "priceMax", label: "Highest price", type: "number" },
  { key: "ttbMin", label: "Shortest, hours", type: "number" },
  { key: "ttbMax", label: "Longest, hours", type: "number" },
  { key: "pphMin", label: "Lowest price per hour", type: "number" },
  { key: "pphMax", label: "Highest price per hour", type: "number" },
  { key: "ocMin", label: "OpenCritic from", type: "number", max: 100 },
  { key: "mcMin", label: "Metacritic from", type: "number", max: 100 },
  { key: "acquiredAfter", label: "Acquired after", type: "date" },
  { key: "acquiredBefore", label: "Acquired before", type: "date" },
];

const FLAGS: Array<{ key: FlagFilter; label: string }> = [
  { key: "requirePrice", label: "Has a price" },
  { key: "requireTTB", label: "Has hours to beat" },
  { key: "requireScore", label: "Has a critic score" },
];

const CRITIC_SOURCES: Array<[CriticSourceFilter, string]> = [
  ["any", "Any"],
  ["metacritic", "Metacritic"],
  ["opencritic", "OpenCritic"],
  ["rawg", "RAWG"],
  ["none", "No score"],
];

export default function FilterPanel({
  id,
  filters,
  onChange,
  members,
}: {
  id: string;
  filters: LibraryFilters;
  onChange: (patch: Partial<LibraryFilters>) => void;
  members: Member[];
}) {
  return (
    <section id={id} aria-label="Filters" className="card space-y-4">
      <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Field label="Member">
          <select className="select" value={filters.member} onChange={(event) => onChange({ member: event.target.value })}>
            <option value={ALL}>All</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Platform">
          <input className="input" value={filters.platform} onChange={(event) => onChange({ platform: event.target.value })} />
        </Field>
        {LIMITS.map(({ key, label, type, max }) => (
          <Field key={key} label={label}>
            <input
              className="input"
              type={type}
              min={type === "number" ? 0 : undefined}
              max={max}
              value={filters[key]}
              onChange={(event) => onChange({ [key]: event.target.value })}
            />
          </Field>
        ))}
        <Field label="Critic score from">
          <select
            className="select"
            value={filters.criticSource}
            onChange={(event) => onChange({ criticSource: event.target.value as CriticSourceFilter })}
          >
            {CRITIC_SOURCES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {FLAGS.map(({ key, label }) => (
          <label key={key} className="inline-flex min-h-6 items-center gap-2">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={filters[key]}
              onChange={(event) => onChange({ [key]: event.target.checked })}
            />
            {label}
          </label>
        ))}
        <button
          type="button"
          className="btn-ghost ml-auto"
          disabled={!countPanelFilters(filters)}
          onClick={() => onChange(NO_PANEL_FILTERS)}
        >
          Clear filters
        </button>
      </div>
    </section>
  );
}
