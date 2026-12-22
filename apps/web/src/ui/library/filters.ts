import { pricePerHour } from "@tracker/core";
import { criticScores, hoursLeft, hoursToBeat, type Row } from "./rows";

export const ALL = "ALL";

export type CriticSourceFilter = "any" | "metacritic" | "opencritic" | "rawg" | "none";

/** Filter fields as typed. An empty string means the filter is off. */
export type AdvancedFilters = {
  priceMin: string;
  priceMax: string;
  ttbMin: string;
  ttbMax: string;
  pphMin: string;
  pphMax: string;
  ocMin: string;
  mcMin: string;
  acquiredAfter: string;
  acquiredBefore: string;
  requirePrice: boolean;
  requireTTB: boolean;
  requireScore: boolean;
  criticSource: CriticSourceFilter;
};

export type LibraryFilters = AdvancedFilters & {
  member: string;
  status: string;
  platform: string;
  search: string;
  /** Only games that can be finished in this many minutes. */
  maxMinutesLeft: number | null;
};

export const NO_ADVANCED_FILTERS: AdvancedFilters = {
  priceMin: "",
  priceMax: "",
  ttbMin: "",
  ttbMax: "",
  pphMin: "",
  pphMax: "",
  ocMin: "",
  mcMin: "",
  acquiredAfter: "",
  acquiredBefore: "",
  requirePrice: false,
  requireTTB: false,
  requireScore: false,
  criticSource: "any",
};

export const NO_FILTERS: LibraryFilters = {
  ...NO_ADVANCED_FILTERS,
  member: ALL,
  status: ALL,
  platform: "",
  search: "",
  maxMinutesLeft: null,
};

/** Everything the filter panel sets, back to off. */
export const NO_PANEL_FILTERS = { ...NO_ADVANCED_FILTERS, member: ALL, platform: "" };

export function countPanelFilters(filters: LibraryFilters): number {
  return (Object.keys(NO_PANEL_FILTERS) as (keyof typeof NO_PANEL_FILTERS)[]).filter(
    (key) => filters[key] !== NO_PANEL_FILTERS[key],
  ).length;
}

function toNumber(raw: string): number | null {
  if (!raw.trim()) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function toTime(raw?: string | null): number | null {
  if (!raw?.trim()) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? time : null;
}

/** True when the value is within the limits. A missing value only passes when there is no limit. */
function within(value: number | null, min: number | null, max: number | null): boolean {
  if (min == null && max == null) return true;
  return value != null && (min == null || value >= min) && (max == null || value <= max);
}

export function filterRows(rows: Row[], filters: LibraryFilters): Row[] {
  const search = filters.search.trim().toLowerCase();
  const platform = filters.platform.trim().toLowerCase();
  const price = [toNumber(filters.priceMin), toNumber(filters.priceMax)] as const;
  const ttb = [toNumber(filters.ttbMin), toNumber(filters.ttbMax)] as const;
  const pph = [toNumber(filters.pphMin), toNumber(filters.pphMax)] as const;
  const acquired = [toTime(filters.acquiredAfter), toTime(filters.acquiredBefore)] as const;
  const ocMin = toNumber(filters.ocMin);
  const mcMin = toNumber(filters.mcMin);

  return rows.filter((row) => {
    if (filters.member !== ALL && (row.memberId ?? "everyone") !== filters.member) return false;
    if (filters.status !== ALL && row.status !== filters.status) return false;
    if (platform && !(row.identity?.platform ?? "").toLowerCase().includes(platform)) return false;
    if (search && !(row.identity?.title ?? "").toLowerCase().includes(search)) return false;

    if (filters.maxMinutesLeft != null) {
      const left = hoursLeft(row);
      if (left == null || left * 60 > filters.maxMinutesLeft) return false;
    }

    const rowPrice = row.price ?? null;
    const rowHours = hoursToBeat(row);
    const { openCritic, metacritic } = criticScores(row);
    const hasScore = openCritic != null || metacritic != null;
    if (filters.requirePrice && rowPrice == null) return false;
    if (filters.requireTTB && rowHours == null) return false;
    if (filters.requireScore && !hasScore) return false;

    if (!within(rowPrice, ...price)) return false;
    if (!within(rowHours, ...ttb)) return false;
    if (!within(pricePerHour(rowPrice ?? undefined, rowHours ?? undefined), ...pph)) return false;
    if (!within(openCritic, ocMin, null)) return false;
    if (!within(metacritic, mcMin, null)) return false;
    if (!within(toTime(row.acquiredAt), ...acquired)) return false;

    if (filters.criticSource !== "any") {
      const source =
        row.identity?.criticScoreSource ??
        (metacritic != null ? "metacritic" : openCritic != null ? "opencritic" : null);
      if (filters.criticSource === "none" ? source != null || hasScore : source !== filters.criticSource) {
        return false;
      }
    }
    return true;
  });
}

export const SORT_FIELDS = ["title", "platform", "status", "price", "ttb", "pph", "oc", "mc", "score", "acquired"] as const;
export type SortField = (typeof SORT_FIELDS)[number];
export type SortDirection = "asc" | "desc";
export type SortState = { field: SortField; direction: SortDirection };

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function sortValue(row: Row, field: SortField): string | number | null {
  switch (field) {
    case "title":
      return row.identity?.title ?? "";
    case "platform":
      return row.identity?.platform ?? "";
    case "status":
      return row.status;
    case "price":
      return row.price ?? null;
    case "ttb":
      return hoursToBeat(row);
    case "pph":
      return pricePerHour(row.price, hoursToBeat(row) ?? undefined);
    case "oc":
      return criticScores(row).openCritic;
    case "mc":
      return criticScores(row).metacritic;
    case "score": {
      const { metacritic, openCritic } = criticScores(row);
      return metacritic ?? openCritic;
    }
    case "acquired":
      return toTime(row.acquiredAt);
  }
}

/** Sorts without changing the input. Entries with no value go last in both directions. */
export function sortRows(rows: Row[], { field, direction }: SortState): Row[] {
  const sign = direction === "asc" ? 1 : -1;
  const isMissing = (value: unknown) => value == null || value === "";
  return rows
    .map((row) => ({ row, value: sortValue(row, field), title: row.identity?.title ?? "" }))
    .sort((a, b) => {
      if (isMissing(a.value) !== isMissing(b.value)) return isMissing(a.value) ? 1 : -1;
      const order =
        typeof a.value === "number" && typeof b.value === "number"
          ? a.value - b.value
          : collator.compare(String(a.value ?? ""), String(b.value ?? ""));
      return order * sign || collator.compare(a.title, b.title) || (a.row.id < b.row.id ? -1 : 1);
    })
    .map(({ row }) => row);
}
