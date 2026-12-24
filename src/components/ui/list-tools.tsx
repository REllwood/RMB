import { useId, type ReactNode } from "react";

import type { ListControls } from "@/lib/useList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/states";

/** The search box and filter above a list of documents. */
export function ListTools({
  noun,
  placeholder,
  filters,
  list,
  summary,
}: {
  /** What is listed, in the plural ("invoices"). */
  noun: string;
  placeholder: string;
  filters: ReadonlyArray<readonly [value: string, label: string]>;
  list: ListControls;
  /** How much matched, announced as it changes. */
  summary?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor={`${id}-search`} className="sr-only">
        Search {noun}
      </label>
      <Input
        id={`${id}-search`}
        type="search"
        className="w-72"
        placeholder={placeholder}
        value={list.state.search}
        onChange={(e) => list.setSearch(e.target.value)}
      />
      <label htmlFor={`${id}-filter`} className="sr-only">
        Show
      </label>
      <Select
        id={`${id}-filter`}
        className="w-44"
        value={list.state.status}
        onChange={(e) => list.setStatus(e.target.value)}
      >
        {filters.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <p role="status" className="ml-auto text-sm text-muted-foreground">
        {summary}
      </p>
    </div>
  );
}

/** Shown when a search or filter matches nothing. */
export function NoMatches({ noun, list }: { noun: string; list: ListControls }) {
  return (
    <EmptyState
      title={`No ${noun} match`}
      description="Try part of a name or number, or a different filter."
      action={
        <Button variant="outline" onClick={list.reset}>
          Clear search and filter
        </Button>
      }
    />
  );
}

/** The end of a list that has more rows than are showing. */
export function ShowMore({
  shown,
  total,
  noun,
  list,
  loading,
}: {
  shown: number;
  total: number;
  noun: string;
  list: ListControls;
  loading: boolean;
}): ReactNode {
  if (shown >= total) return null;
  return (
    <div className="flex items-center justify-center gap-3 border-t p-3 text-sm text-muted-foreground">
      <span>
        Showing {shown.toLocaleString()} of {total.toLocaleString()} {noun}
      </span>
      <Button
        variant="outline"
        size="sm"
        onClick={list.showMore}
        loading={loading}
        loadingLabel="Loading…"
      >
        Show more
      </Button>
    </div>
  );
}
