export type Batch = { paths: string[]; git: boolean; full: boolean };
export const all: Batch = { paths: [], full: true, git: true };

export function affects(batch: Batch, path: string, staged?: boolean) {
  if (batch.full || (staged !== undefined && batch.git)) return true;
  return staged !== true && batch.paths.some(changed => path === changed || path.startsWith(changed + "/"));
}

// Pierre directory paths have a trailing slash. A renamed directory may also
// replace an already loaded subtree, even without events for individual files.
export function directories(batch: Batch, loaded: Iterable<string>, base = "") {
  const paths = new Set<string>();
  for (const path of batch.paths) paths.add(path.slice(0, path.lastIndexOf("/") + 1));
  const targets = ["", ...loaded].filter(dir => batch.full || paths.has(base + dir) ||
    batch.paths.some(path => (base + dir).startsWith(path + "/")));
  return targets.sort((a, b) => a.length - b.length);
}

export class Updates {
  private listeners = new Set<(batch: Batch) => void>();

  subscribe = (listener: (batch: Batch) => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  publish = (batch: Batch) => {
    for (const listener of this.listeners) listener(batch);
  };

  refresh = () => this.publish(all);
}
