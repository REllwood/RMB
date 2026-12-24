import { useEffect, useState } from "react";

import type { ListQuery } from "@/lib/types";

/** How many rows a list shows at first, and adds each time "Show more" is pressed. */
export const PAGE_SIZE = 50;

export type ListState = ListQuery & { search: string };

export type ListControls = {
  /** What the search box and filter show. */
  state: ListState;
  /** What to ask the backend for: the same, once typing pauses. */
  query: ListState;
  setSearch: (search: string) => void;
  setStatus: (status: string) => void;
  showMore: () => void;
  reset: () => void;
  /** A search or filter is on, so an empty list doesn't mean there is nothing at all. */
  narrowed: boolean;
};

/** The search, filter and length of a list. Kept by the page, so they survive opening a record. */
export function useList(initial: { status?: string; search?: string } = {}): ListControls {
  const [state, setState] = useState<ListState>({
    search: initial.search ?? "",
    status: initial.status ?? "all",
    limit: PAGE_SIZE,
  });
  const [search, setQuerySearch] = useState(state.search);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuerySearch(state.search), 150);
    return () => window.clearTimeout(timer);
  }, [state.search]);

  return {
    state,
    query: { ...state, search },
    setSearch: (next) => setState((s) => ({ ...s, search: next, limit: PAGE_SIZE })),
    setStatus: (status) => setState((s) => ({ ...s, status, limit: PAGE_SIZE })),
    showMore: () => setState((s) => ({ ...s, limit: s.limit + PAGE_SIZE })),
    reset: () => setState({ search: "", status: "all", limit: PAGE_SIZE }),
    narrowed: state.search.trim() !== "" || state.status !== "all",
  };
}
