export type * from "../drizzle/schema";
export * from "./_core/errors";

export type WorkspaceStatus = "operational" | "degraded" | "offline" | "unconfigured" | "error";
export type SourceKind = "PDF" | "DOCX" | "MD" | "CSV" | "JSON" | "URL" | "TXT" | "AUDIO" | "VIDEO";

export interface Citation {
  documentId: string;
  document: string;
  chunk: string;
  chunkIndex?: number;
  score: number;
  excerpt: string;
  startTimestamp?: string;
  endTimestamp?: string;
  startSec?: number;
  endSec?: number;
  speaker?: string;
}

export interface WorkspaceMetricSet {
  users: number;
  documents: number;
  queries: number;
  avgLatency: number;
  errorRate: number;
  dailyActiveUsers: number;
}
