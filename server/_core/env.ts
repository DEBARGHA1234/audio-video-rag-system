// Environment values are read at access time so updates in tests/runtime apply immediately.
export const ENV = {
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  get supabaseUrl() { return process.env.SUPABASE_URL ?? ""; },
  get supabaseServiceRoleKey() { return process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""; },
  get jwtSecret() { return process.env.JWT_SECRET ?? ""; },
  get geminiApiKey() { return process.env.GEMINI_API_KEY ?? ""; },
  get geminiModel() { return process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"; },
  get geminiFallbackModel() { return (process.env.GEMINI_FALLBACK_MODEL ?? "").trim(); },
  get geminiEmbeddingModel() { return process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001"; },
  get geminiEmbeddingDimensions() {
    const parsed = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS || "768");
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 768;
  },
  get port() { return process.env.PORT ?? "3000"; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get disableAuth() { return process.env.DISABLE_AUTH === "true"; },
  get allowedOrigins() { return process.env.ALLOWED_ORIGINS ?? ""; },
};
