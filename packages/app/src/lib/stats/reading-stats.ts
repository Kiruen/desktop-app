/**
 * Proxy re-export — actual implementation lives in @app/core/stats
 */
export {
  ReadingStatsService,
  readingStatsService,
} from "@app/core/stats/reading-stats";
export type {
  DailyStats,
  BookStats,
  OverallStats,
  PeriodBookStats,
  TrendPoint,
} from "@app/core/stats/reading-stats";
