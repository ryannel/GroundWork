export interface ExtractedSchedule {
  readonly cron?: string;
  readonly every?: string;
}

function formatDurationMs(ms: number): string {
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) return `${ms / 86_400_000}d`;
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms >= 1_000 && ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

/**
 * Extracts cron or interval metadata from Spring `@Scheduled(...)` annotations.
 */
export function extractSpringSchedule(expr: string): ExtractedSchedule {
  const mCron = expr.match(/\bcron\s*=\s*"([^"]+)"/);
  if (mCron?.[1]) return { cron: mCron[1].trim() };

  const mFixedStr = expr.match(/\b(?:fixedRateString|fixedDelayString)\s*=\s*"([^"]+)"/);
  if (mFixedStr?.[1]) {
    const raw = mFixedStr[1].trim();
    const num = Number(raw);
    return { every: Number.isFinite(num) && num > 0 ? formatDurationMs(num) : raw };
  }

  const mFixed = expr.match(/\b(?:fixedRate|fixedDelay)\s*=\s*(\d[\d_]*)/);
  if (mFixed?.[1]) {
    const ms = Number(mFixed[1].replace(/_/g, ""));
    if (Number.isFinite(ms) && ms > 0) return { every: formatDurationMs(ms) };
  }

  return {};
}

/**
 * Extracts cron expression from Azure Functions `[TimerTrigger("...")]` attributes.
 */
export function extractAzureTimerSchedule(line: string): ExtractedSchedule {
  const m = line.match(/\[TimerTrigger\(\s*"([^"]+)"/);
  if (!m?.[1]) return {};
  const val = m[1].trim();
  if (/^%[^%]+%$/.test(val)) return { every: val };
  return { cron: val };
}

/**
 * Extracts cron or interval from Hangfire `RecurringJob.AddOrUpdate(...)` calls.
 */
export function extractHangfireSchedule(expr: string): ExtractedSchedule {
  const mCronHelper = expr.match(/\bCron\.(Minutely|Hourly|Daily|Weekly|Monthly|Yearly)\s*\(/);
  if (mCronHelper?.[1]) {
    const map: Record<string, string> = {
      Minutely: "* * * * *",
      Hourly: "0 * * * *",
      Daily: "0 0 * * *",
      Weekly: "0 0 * * 0",
      Monthly: "0 0 1 * *",
      Yearly: "0 0 1 1 *",
    };
    return { cron: map[mCronHelper[1]] ?? mCronHelper[1].toLowerCase() };
  }
  const mCronLit = expr.match(/["']([0-9*/,?-]+(?:\s+[0-9*/,?-]+){4,5})["']/);
  if (mCronLit?.[1]) return { cron: mCronLit[1].trim() };
  return {};
}
