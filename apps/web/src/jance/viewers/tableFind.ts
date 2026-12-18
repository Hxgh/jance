export type TableMatch = { row: number; column: number; query: string };

// Scan actual cells, including unmounted rows and columns. Keep only the current hit.
export function findCell(rows: readonly (readonly string[])[], value: string, previous: boolean, current?: TableMatch) {
  const query = value.toLowerCase();
  if (!query || !rows.length) return;
  const start = current?.query === query ? current : undefined;
  const step = previous ? -1 : 1;
  let row = start?.row ?? (previous ? rows.length - 1 : 0);
  const limit = start ? rows.length + 1 : rows.length;
  for (let count = 0; count < limit; count++) {
    const cells = rows[row];
    const first = count === 0 && start ? start.column + step : previous ? cells.length - 1 : 0;
    for (let column = first; column >= 0 && column < cells.length; column += step) {
      if (cells[column].toLowerCase().includes(query)) return { row, column, query };
    }
    row = (row + step + rows.length) % rows.length;
  }
}
