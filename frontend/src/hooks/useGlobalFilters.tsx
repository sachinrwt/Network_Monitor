import React, { createContext, useContext, useState } from "react";
import type { TimeRangePreset } from "@/types/api";

interface GlobalFiltersContextValue {
  range: TimeRangePreset;
  setRange: (range: TimeRangePreset) => void;
  siteId: string;
  setSiteId: (siteId: string) => void;
  useUtc: boolean;
  setUseUtc: (utc: boolean) => void;
  darkMode: boolean;
  setDarkMode: (dark: boolean) => void;
}

const GlobalFiltersContext = createContext<GlobalFiltersContextValue | null>(null);

export function GlobalFiltersProvider({ children }: { children: React.ReactNode }) {
  const [range, setRange] = useState<TimeRangePreset>("1h");
  const [siteId, setSiteId] = useState<string>("default");
  const [useUtc, setUseUtc] = useState<boolean>(false);
  const [darkMode, setDarkMode] = useState<boolean>(false);

  return (
    <GlobalFiltersContext.Provider
      value={{ range, setRange, siteId, setSiteId, useUtc, setUseUtc, darkMode, setDarkMode }}
    >
      <div className={darkMode ? "dark" : ""}>{children}</div>
    </GlobalFiltersContext.Provider>
  );
}

export function useGlobalFilters(): GlobalFiltersContextValue {
  const ctx = useContext(GlobalFiltersContext);
  if (!ctx) {
    throw new Error("useGlobalFilters must be used inside GlobalFiltersProvider");
  }
  return ctx;
}
