const number = new Intl.NumberFormat("en-GB");
const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

export const fmtNumber = (n: number | null | undefined) => (n == null ? "—" : number.format(n));
export const fmtPercent = (x: number | null | undefined, digits = 1) =>
  x == null ? "—" : `${(x * 100).toFixed(digits)}%`;
export const fmtDateTime = (iso: string | Date | null | undefined) =>
  iso ? dateTime.format(typeof iso === "string" ? new Date(iso) : iso) : "—";
export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
