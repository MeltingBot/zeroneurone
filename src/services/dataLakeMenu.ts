import { create } from 'zustand';

/** The context menu of a DataLake point, open on the canvas or the map (null: closed). */
interface DataLakeMenu {
  menu: { x: number; y: number; doc: Record<string, unknown> } | null;
  open: (x: number, y: number, doc: Record<string, unknown>) => void;
  close: () => void;
}

export const useDataLakeMenu = create<DataLakeMenu>((set) => ({
  menu: null,
  open: (x, y, doc) => set({ menu: { x, y, doc } }),
  close: () => set({ menu: null }),
}));
