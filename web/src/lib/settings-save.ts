/**
 * web/src/lib/settings-save.ts — the one sticky Save in Settings, with no
 * React. Each form that the Save covers (the main form, the agent editor,
 * Home and notes) reports whether it holds unsaved edits and how to save
 * them. The Save bar is "unsaved" while any form is, and one press saves
 * every form that has edits. The leave guard reads the same answer, so it
 * sees edits in all of them.
 */

export type SaveFn = () => Promise<void>;

export interface SaveRegistry {
  /** A form says where it stands. `save` undefined = the form is gone. */
  report: (id: string, dirty: boolean, save: SaveFn | undefined) => void;
  /** Any form has unsaved edits. */
  dirty: () => boolean;
  /** The forms with unsaved edits, in the order they first reported. */
  dirtyIds: () => string[];
  /**
   * Save every form with unsaved edits, one after the other. The first
   * failure stops the run and is thrown (its form, and any after it, stay
   * unsaved, so a second press tries them again).
   */
  saveAll: () => Promise<void>;
  /** Called whenever `dirty()` may have changed. Returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
}

export function createSaveRegistry(): SaveRegistry {
  const forms = new Map<string, { dirty: boolean; save: SaveFn }>();
  const listeners = new Set<() => void>();
  const dirtyIds = (): string[] => [...forms].filter(([, f]) => f.dirty).map(([id]) => id);
  return {
    report(id, dirty, save) {
      const before = forms.get(id)?.dirty ?? false;
      if (save === undefined) forms.delete(id);
      else forms.set(id, { dirty, save });
      const after = forms.get(id)?.dirty ?? false;
      if (before !== after) for (const l of [...listeners]) l();
    },
    dirty: () => dirtyIds().length > 0,
    dirtyIds,
    async saveAll() {
      for (const id of dirtyIds()) {
        const form = forms.get(id);
        // A form can go away (or come clean) while an earlier one saves.
        if (form?.dirty) await form.save();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
