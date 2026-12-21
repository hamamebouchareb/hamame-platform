type Page<Cursor> = { take: number; cursor?: Cursor; skip?: number };

// For jobs and endpoints whose contract requires every row. The caller must
// order by a stable key, with a unique tie-breaker for equal timestamps.
export function pageCollector<Key, Cursor>(cursorFor: (last: Key) => Cursor) {
  return async function collect<Row extends Key>(
    read: (page: Page<Cursor>) => Promise<Row[]>,
    take = 500
  ): Promise<Row[]> {
    const rows: Row[] = [];
    let page: Page<Cursor> = { take };
    for (;;) {
      const batch = await read(page);
      rows.push(...batch);
      if (batch.length < take) return rows;
      page = { take, cursor: cursorFor(batch[batch.length - 1]), skip: 1 };
    }
  };
}

export const collectById = pageCollector(({ id }: { id: string }) => ({ id }));
