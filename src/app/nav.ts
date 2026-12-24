import { createContext, useCallback, useContext, useEffect, useState } from "react";

import type { SectionId } from "@/app/sections";

/** What to do in a section when it isn't opening one record. */
export type NavIntent = {
  /** Start its list on this filter (e.g. overdue invoices). */
  filter?: string;
  /** Start its list on this search. */
  search?: string;
  /** Start a new document for this customer. */
  newForCustomer?: number;
};

/** Go to a section, optionally opening one record there (e.g. the invoice a quote became). */
export type GoTo = (section: SectionId, recordId?: number | null, intent?: NavIntent) => void;

/** Imperative section navigation, provided by Layout. */
export const NavContext = createContext<GoTo>(() => {});

export function useNav(): GoTo {
  return useContext(NavContext);
}

/** The record the current section was opened on, if navigation asked for one. */
export const NavTargetContext = createContext<number | null>(null);

/** What navigation asked the current section to do, if it wasn't opening a record. */
export const NavIntentContext = createContext<NavIntent>({});

/** Moves keyboard focus to the start of the main content (provided by Layout). */
export const ViewFocusContext = createContext<() => void>(() => {});

/**
 * State for a page's current view (list / detail / form). Switching views unmounts whatever had
 * focus, so each switch also moves focus to the main content instead of dropping it on the page.
 * `initial` receives the record navigation asked this section to open, if any, and the intent.
 */
export function useView<T>(
  initial: (recordId: number | null, intent: NavIntent) => T,
): [T, (next: T) => void] {
  const target = useContext(NavTargetContext);
  const intent = useContext(NavIntentContext);
  const [view, setView] = useState<T>(() => initial(target, intent));
  const focusView = useContext(ViewFocusContext);
  const show = useCallback(
    (next: T) => {
      setView(next);
      focusView();
    },
    [focusView],
  );
  return [view, show];
}

/** Records whether a form has unsaved changes (provided by Layout). */
export const UnsavedChangesContext = createContext<(form: symbol, dirty: boolean) => void>(
  () => {},
);

/** While `dirty`, leaving the section asks before the form's changes are discarded. */
export function useUnsavedChanges(dirty: boolean) {
  const report = useContext(UnsavedChangesContext);
  const [form] = useState(() => Symbol("form"));
  useEffect(() => {
    report(form, dirty);
    return () => report(form, false);
  }, [report, form, dirty]);
}

/** `useUnsavedChanges` for a form whose whole state is `value`: dirty once it has changed. */
export function useUnsavedEdits(value: unknown) {
  const [start] = useState(() => JSON.stringify(value));
  useUnsavedChanges(JSON.stringify(value) !== start);
}
