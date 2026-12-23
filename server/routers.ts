import { z } from "zod";
import { router, publicProcedure } from "./_core/trpc";
import { systemRouter } from "./_core/systemRouter";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import {
  askQuestion,
  getAdminMetrics,
  getEvaluations,
  getOverview,
  getSettings,
  getSystemStatus,
  ingestSource,
  listDocuments,
  resetWorkspace,
  runEvaluation,
  updateSettings,
} from "./workspace";

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),
  workspace: router({
    status: publicProcedure.query(() => getSystemStatus()),
    overview: publicProcedure.query(() => getOverview()),
    documents: publicProcedure
      .input(
        z.object({
          page: z.number().int().min(1).default(1),
          pageSize: z.number().int().min(1).max(50).default(6),
          search: z.string().default(""),
        })
      )
      .query(({ input }) => listDocuments(input.page, input.pageSize, input.search)),
    ingest: publicProcedure
      .input(
        z.object({
          source: z.string().min(1).max(200000),
          name: z.string().max(240).optional(),
          kind: z.string().optional(),
          content: z.string().max(200000).optional(),
          size: z.number().optional(),
          sessionId: z.string().max(120).optional(),
        })
      )
      .mutation(({ input }) => ingestSource(input)),
    ask: publicProcedure
      .input(
        z.object({
          question: z.string().min(2).max(2000),
          sessionId: z.string().max(120).optional(),
        })
      )
      .mutation(({ input }) => askQuestion(input.question, input.sessionId)),
    resetWorkspace: publicProcedure.mutation(() => resetWorkspace()),
    evaluations: publicProcedure.query(() => getEvaluations()),
    runEvaluation: publicProcedure.mutation(() => runEvaluation()),
    admin: publicProcedure.query(() => getAdminMetrics()),
    settings: publicProcedure.query(() => getSettings()),
    updateSettings: publicProcedure
      .input(
        z.object({
          topK: z.number().int().min(1).max(20),
          notifications: z.boolean(),
          answerCacheEnabled: z.boolean(),
          evaluationTelemetryEnabled: z.boolean(),
          theme: z.enum(["light", "dark"]).optional(),
        })
      )
      .mutation(({ input }) => updateSettings(input)),
  }),
});

export type AppRouter = typeof appRouter;
