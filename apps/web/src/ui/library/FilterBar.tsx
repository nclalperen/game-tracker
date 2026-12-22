import { useEffect, useId, useState, type ReactNode } from "react";
import type { Member } from "@tracker/core";
import {
  ALL,
  hasAdvancedFilters,
  NO_ADVANCED_FILTERS,
  type AdvancedFilters,
  type CriticSourceFilter,
  type LibraryFilters,
} from "./filters";
import { STATUSES } from "./rows";

const SEARCH_DELAY_MS = 120;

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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

export default function FilterBar({
  filters,
  onChange,
  members,
  children,
}: {
  filters: LibraryFilters;
  onChange: (patch: Partial<LibraryFilters>) => void;
  members: Member[];
  /** Page actions, shown after the filters. */
  children?: ReactNode;
}) {
  const [search, setSearch] = useState(filters.search);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  const advancedActive = hasAdvancedFilters(filters);

  useEffect(() => setSearch(filters.search), [filters.search]);

  // Typing stays instant; the list follows once the typing pauses.
  useEffect(() => {
    if (search === filters.search) return;
    const timer = window.setTimeout(() => onChange({ search }), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search, filters.search, onChange]);

  return (
    <section aria-label="Filters" className="space-y-3">
      <div className="library-toolbar">
        <Field label="Search titles">
          <input type="search" className="input" value={search} onChange={(event) => setSearch(event.target.value)} />
        </Field>
        <Field label="Status">
          <select className="select" value={filters.status} onChange={(event) => onChange({ status: event.target.value })}>
            <option value={ALL}>All</option>
            {STATUSES.map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </Field>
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
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-ghost"
          aria-expanded={advancedOpen}
          aria-controls={advancedId}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          More filters{advancedActive ? " (on)" : ""}
        </button>
        {children}
      </div>

      <div id={advancedId} hidden={!advancedOpen} className="card space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
            disabled={!advancedActive}
            onClick={() => onChange(NO_ADVANCED_FILTERS)}
          >
            Reset these filters
          </button>
        </div>
      </div>
    </section>
  );
}
