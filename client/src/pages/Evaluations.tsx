import {
  AlertCircle,
  CheckCircle2,
  CircleAlert,
  Gauge,
  Play,
  ShieldCheck,
  Sparkles,
  Target,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import AppShell, { SectionHeader, StatusPill } from "@/components/AppShell";
import { MetricCard } from "@/components/MetricCard";
import { trpc } from "@/lib/trpc";

export default function Evaluations() {
  const evaluation = trpc.workspace.evaluations.useQuery();
  const run = trpc.workspace.runEvaluation.useMutation({
    onSuccess: result => {
      toast.success("Evaluation complete", {
        description: `${result.cases} cases scored against the active corpus using Gemini.`,
      });
      evaluation.refetch();
    },
    onError: error => toast.error("Evaluation failed", { description: error.message }),
  });

  const data = evaluation.data;
  const summary = data?.summary;

  return (
    <AppShell>
      <div className="space-y-8">
        <SectionHeader
          eyebrow="Quality / retrieval + generation"
          title="RAG evaluation"
          description="Run real retrieval, grounded generation, and LLM-as-judge scoring against your active evaluation cases."
          action={
            <Button onClick={() => run.mutate()} disabled={run.isPending}>
              <Play size={15} /> {run.isPending ? "Running…" : "Run evaluation"}
            </Button>
          }
        />

        {evaluation.isError && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-600 dark:text-red-400">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span>Failed to load evaluations: {evaluation.error.message}</span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <MetricCard
            label="Context precision"
            value={summary ? `${Math.round(summary.contextPrecision * 100)}%` : "—"}
            note="Relevant chunks retrieved"
            icon={<Target size={16} />}
            tone="cyan"
            loading={evaluation.isLoading}
          />
          <MetricCard
            label="Faithfulness"
            value={summary ? `${(summary.faithfulness * 100).toFixed(1)}%` : "—"}
            note="Claims supported by context"
            icon={<ShieldCheck size={16} />}
            tone="violet"
            loading={evaluation.isLoading}
          />
          <MetricCard
            label="Answer relevancy"
            value={summary ? `${Math.round(summary.answerRelevancy * 100)}%` : "—"}
            note="Answer matches intent"
            icon={<Sparkles size={16} />}
            tone="amber"
            loading={evaluation.isLoading}
          />
          <MetricCard
            label="Retrieval p95"
            value={summary ? `${summary.retrievalP95.toFixed(2)}s` : "—"}
            note="Context lookup latency"
            icon={<Gauge size={16} />}
            tone="coral"
            loading={evaluation.isLoading}
          />
          <MetricCard
            label="Cost / request"
            value={summary ? `$${summary.costPerRequest.toFixed(5)}` : "—"}
            note="Token-based estimate"
            icon={<span className="font-mono text-xs">$</span>}
            tone="cyan"
            loading={evaluation.isLoading}
          />
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.8fr)]">
          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">Score trend / last 7 days</p>
              <h3 className="mt-1 text-lg font-semibold">Measured evaluation history</h3>
            </div>
            <div className="space-y-5 p-5 sm:p-6">
              {data?.trend.length ? (
                data.trend.map(day => (
                  <div key={day.day} className="grid grid-cols-[36px_1fr_48px] items-center gap-3">
                    <span className="font-mono text-[10px] text-[var(--muted)]">{day.day}</span>
                    <div className="space-y-1.5">
                      <div className="metric-bar">
                        <span className="bg-[var(--cyan)]" style={{ width: `${day.precision}%` }} />
                      </div>
                      <div className="metric-bar">
                        <span className="bg-[var(--violet)]" style={{ width: `${day.faithfulness}%` }} />
                      </div>
                      <div className="metric-bar">
                        <span className="bg-[var(--amber)]" style={{ width: `${day.relevancy}%` }} />
                      </div>
                    </div>
                    <span className="font-mono text-[10px] text-[var(--muted)]">
                      {day.faithfulness.toFixed(1)}
                    </span>
                  </div>
                ))
              ) : (
                <p className="text-xs text-[var(--muted)]">
                  No evaluation trend records yet. Click &ldquo;Run evaluation&rdquo; to generate real scores.
                </p>
              )}
              <div className="mt-7 flex flex-wrap gap-5 border-t border-[var(--line)] pt-5 text-[11px] text-[var(--muted)]">
                <span className="flex items-center gap-2">
                  <i className="legend-dot bg-[var(--cyan)]" /> Precision
                </span>
                <span className="flex items-center gap-2">
                  <i className="legend-dot bg-[var(--violet)]" /> Faithfulness
                </span>
                <span className="flex items-center gap-2">
                  <i className="legend-dot bg-[var(--amber)]" /> Relevancy
                </span>
              </div>
            </div>
          </div>

          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">Evaluation protocol</p>
              <h3 className="mt-1 text-lg font-semibold">What gets measured</h3>
            </div>
            <div className="divide-y divide-[var(--line)]">
              <ProtocolRow
                label="Context precision"
                description="Are the retrieved chunks relevant to the question?"
                icon={Target}
              />
              <ProtocolRow
                label="Faithfulness"
                description="Can every answer claim be supported by evidence?"
                icon={ShieldCheck}
              />
              <ProtocolRow
                label="Answer relevancy"
                description="Does the answer address the user's actual intent?"
                icon={Sparkles}
              />
              <ProtocolRow
                label="Retrieval latency"
                description="How long does vector retrieval take before generation?"
                icon={Gauge}
              />
            </div>
          </div>
        </div>

        <div className="panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--line)] p-5 sm:p-6">
            <div>
              <p className="eyebrow">Case review / {data?.cases.length ?? 0} cases</p>
              <h3 className="mt-1 text-lg font-semibold">Evaluation set</h3>
            </div>
            <StatusPill
              label={summary ? `Last run · ${summary.lastRunAt}` : "No runs yet"}
              tone={summary ? "info" : "warn"}
            />
          </div>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Question</th>
                  <th>Precision</th>
                  <th>Faithfulness</th>
                  <th>Relevancy</th>
                  <th>Retrieval</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data?.cases.length ? (
                  data.cases.map(item => (
                    <tr key={item.id}>
                      <td className="min-w-[280px]">
                        <p className="text-sm font-medium">{item.question}</p>
                        <p className="mt-1 font-mono text-[10px] text-[var(--muted)]">{item.id}</p>
                      </td>
                      <td className="font-mono text-xs">{Math.round(item.precision * 100)}%</td>
                      <td className="font-mono text-xs">{Math.round(item.faithfulness * 100)}%</td>
                      <td className="font-mono text-xs">{Math.round(item.relevancy * 100)}%</td>
                      <td className="font-mono text-xs text-[var(--muted)]">{item.latency.toFixed(2)}s</td>
                      <td>
                        {item.status === "passed" ? (
                          <span className="flex items-center gap-2 text-xs font-semibold text-[var(--cyan-ink)]">
                            <CheckCircle2 size={15} /> Passed
                          </span>
                        ) : (
                          <span className="flex items-center gap-2 text-xs font-semibold text-[var(--amber-ink)]">
                            <CircleAlert size={15} /> {item.status}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="text-center text-xs text-[var(--muted)]">
                      No active evaluation cases found in Supabase table `evaluation_cases`.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function ProtocolRow({
  label,
  description,
  icon: Icon,
}: {
  label: string;
  description: string;
  icon: LucideIcon;
}) {
  return (
    <div className="flex gap-3 p-5">
      <div className="mini-icon">
        <Icon size={15} />
      </div>
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{description}</p>
      </div>
    </div>
  );
}
