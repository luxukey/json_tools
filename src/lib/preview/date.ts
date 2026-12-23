import { t } from "@/stores/editorStore";
import type { Previewer } from "./types";
import { genTable } from "./utils";

export interface ParsedPreviewDate {
  date: Date;
  source: "iso" | "timestamp";
  /** Present when the input was an epoch timestamp. */
  timestampSeconds?: number;
}

const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const MIN_TIMESTAMP_SECONDS = 946684800; // 2000-01-01T00:00:00Z
const MAX_TIMESTAMP_SECONDS = 4102444800; // 2100-01-01T00:00:00Z

function parseIsoPreviewDate(value: string): Date | undefined {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const millisecond = match[7] !== undefined ? Number(match[7].padEnd(3, "0")) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  // Validate calendar day (e.g. reject 2024-02-30 and 2023-02-29).
  const calendarCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return undefined;
  }
  const zone = match[8];
  let offsetMinutes = 0;
  if (zone && zone !== "Z") {
    const sign = zone[0] === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMins = Number(digits.slice(2, 4));
    if (offsetHours > 23 || offsetMins > 59) return undefined;
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - offsetMinutes * 60_000;
  if (!Number.isFinite(utcMs)) return undefined;
  return new Date(utcMs);
}

/** Parse ISO-8601 dates/datetimes or 10/13-digit epoch timestamps within 2000–2100. */
export function parsePreviewDate(value: string): ParsedPreviewDate | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d{10}$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (seconds < MIN_TIMESTAMP_SECONDS || seconds > MAX_TIMESTAMP_SECONDS) return undefined;
    return { date: new Date(seconds * 1000), source: "timestamp", timestampSeconds: seconds };
  }
  if (/^\d{13}$/.test(trimmed)) {
    const ms = Number(trimmed);
    if (ms < MIN_TIMESTAMP_SECONDS * 1000 || ms > MAX_TIMESTAMP_SECONDS * 1000) return undefined;
    const seconds = Math.floor(ms / 1000);
    return { date: new Date(ms), source: "timestamp", timestampSeconds: seconds };
  }
  const iso = parseIsoPreviewDate(trimmed);
  if (!iso) return undefined;
  return { date: iso, source: "iso" };
}

export function formatRelativeDuration(diffMs: number): { past: boolean; duration: string } {
  const absDiffMs = Math.abs(diffMs);
  const seconds = Math.floor(absDiffMs / 1000) % 60;
  const minutes = Math.floor(absDiffMs / (1000 * 60)) % 60;
  const hours = Math.floor(absDiffMs / (1000 * 60 * 60)) % 24;
  const days = Math.floor(absDiffMs / (1000 * 60 * 60 * 24));
  let duration = "";
  if (days > 0) duration += `${days}d`;
  if (hours > 0) duration += `${hours}h`;
  if (minutes > 0) duration += `${minutes}m`;
  if (seconds > 0) duration += `${seconds}s`;
  if (duration === "") duration = "0s";
  return { past: diffMs >= 0, duration };
}

export const datePreviewer: Previewer = {
  detector: (value) => parsePreviewDate(value) !== undefined,
  generator: (value) => {
    const parsed = parsePreviewDate(value);
    if (!parsed) return "";
    const v = parsed.date;
    const rfc3339 = v.toISOString();
    const local = v.toLocaleString();
    const timestamp = Math.floor(v.getTime() / 1000);
    const diffMs = Date.now() - v.getTime();
    const { past, duration } = formatRelativeDuration(diffMs);

    return genTable({
      [t("Preview.ISO")]: rfc3339,
      [t("Preview.Local")]: local,
      [t("Preview.Timestamp")]: String(timestamp),
      [t("Preview.RelativeTime")]: past
        ? t("Preview.TimeAgo", { duration })
        : t("Preview.TimeFromNow", { duration }),
    });
  },
};
