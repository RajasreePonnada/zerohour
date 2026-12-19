// Small text helpers shared by the pages.

/// 0x1234…abcd
export function shortHex(hex: string, lead = 6, tail = 4): string {
  if (hex.length <= 2 + lead + tail) return hex;
  return `${hex.slice(0, 2 + lead)}…${hex.slice(-tail)}`;
}

/// A span of seconds as 09:41, or 1:02:03 past an hour.
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const pad = (n: number): string => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}

/// A chain timestamp as a local time of day.
export function timeOfDay(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/// Tenths of a minute as a plain number: 35 -> 3.5
export function minutesText(minutesX10: number): string {
  return String(minutesX10 / 10);
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/// A span of seconds in words: 8 seconds, 2 minutes 5 seconds.
export function span(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes === 0) return count(rest, "second");
  return rest === 0 ? count(minutes, "minute") : `${count(minutes, "minute")} ${count(rest, "second")}`;
}
