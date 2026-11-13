import type {CellView} from '../contracts/notebook-view';
export function reading(cells: readonly CellView[]) {return new Set(cells.map(c=>c.id));}
export function editing(cells: readonly CellView[], id: string) {
  const previews=reading(cells); previews.delete(id); return previews;
}
