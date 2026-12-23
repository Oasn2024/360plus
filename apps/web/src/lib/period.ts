export type Period = "week" | "month" | "year";

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parseDay = (s: string) => new Date(s + "T00:00:00");

// Calendar week (Monday to Sunday), calendar month or calendar year containing the chosen day.
export function periodRange(period: Period, day: string): [string, string] {
  const d = parseDay(day);
  if (period === "week") {
    const start = new Date(d); start.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const end = new Date(start); end.setDate(start.getDate() + 6);
    return [ymd(start), ymd(end)];
  }
  if (period === "month") return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  return [`${d.getFullYear()}-01-01`, `${d.getFullYear()}-12-31`];
}

// [start, end) as timestamps for querying timestamptz columns.
export function periodBounds(from: string, to: string): [string, string] {
  const end = parseDay(to); end.setDate(end.getDate() + 1);
  return [parseDay(from).toISOString(), end.toISOString()];
}

export const PERIOD_LABEL: Record<Period, string> = { week: "Weekly", month: "Monthly", year: "Annual" };

// Text typed by vendors or staff that starts like a formula gets a leading ' so a spreadsheet shows it instead of running it.
export const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && !/^-?[\d.]+$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function downloadCsv(name: string, rows: unknown[][]) {
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\n")], { type: "text/csv" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
