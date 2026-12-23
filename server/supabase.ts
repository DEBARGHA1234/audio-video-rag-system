import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function getSupabase() {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Supabase server configuration is missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }
  client = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    db: { schema: "public" },
  });
  return client;
}

export const CONTEXTCORE_WORKSPACE_ID = "00000000-0000-0000-0000-000000000001";

export type SupabaseErrorLike = {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
};

export function formatSupabaseError(
  error: SupabaseErrorLike,
  status?: number,
  statusText?: string
): string {
  const parts: string[] = [];
  if (status) parts.push(`HTTP ${status}${statusText ? ` ${statusText}` : ""}`);
  if (error.code) parts.push(`code=${error.code}`);
  if (error.message) parts.push(error.message);
  if (error.details) parts.push(`details=${error.details}`);
  if (error.hint) parts.push(`hint=${error.hint}`);
  return parts.length > 0 ? parts.join(" | ") : JSON.stringify(error);
}

export function requireData<T>(
  result: { data: T | null; error: SupabaseErrorLike | null; status?: number; statusText?: string },
  operation: string
): T {
  if (result.error) {
    console.error(`[Supabase] ${operation} failed:`, {
      status: result.status,
      statusText: result.statusText,
      code: result.error.code,
      message: result.error.message,
      details: result.error.details,
      hint: result.error.hint,
    });
    throw new Error(`${operation} failed: ${formatSupabaseError(result.error, result.status, result.statusText)}`);
  }
  if (result.data === null) throw new Error(`${operation} returned no data.`);
  return result.data;
}

export function requireMutation(
  result: { error: SupabaseErrorLike | null; status?: number; statusText?: string },
  operation: string
) {
  if (result.error) {
    console.error(`[Supabase] ${operation} failed:`, {
      status: result.status,
      statusText: result.statusText,
      code: result.error.code,
      message: result.error.message,
      details: result.error.details,
      hint: result.error.hint,
    });
    throw new Error(`${operation} failed: ${formatSupabaseError(result.error, result.status, result.statusText)}`);
  }
}
