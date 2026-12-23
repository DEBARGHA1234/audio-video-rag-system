import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Database,
  Gauge,
  Layers3,
  Server,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import AppShell, { SectionHeader, StatusPill } from "@/components/AppShell";
import { MetricCard } from "@/components/MetricCard";
import { trpc } from "@/lib/trpc";

const chartTooltip = {
  contentStyle: {
    background: "var(--surface-strong)",
    border: "1px solid var(--line-strong)",
    borderRadius: 10,
    color: "var(--ink)",
    fontSize: 12,
  },
  itemStyle: { color: "var(--ink)" },
  labelStyle: { color: "var(--muted)" },
};

export default function Admin() {
  const admin = trpc.workspace.admin.useQuery();
  const data = admin.data;

  const overallHealthy =
    data?.health.api === "operational" && data?.health.database === "operational";

  return (
    <AppShell>
      <div className="space-y-8">
        <SectionHeader
          eyebrow="Operations / live telemetry"
          title="Admin dashboard"
          description="Real metrics read directly from Supabase, MySQL health checks, and Gemini API configuration."
          action={
            <StatusPill
              label={
                admin.isError
                  ? "Telemetry error"
                  : !data
                    ? "Loading…"
                    : overallHealthy
                      ? "All systems operational"
                      : "Needs configuration"
              }
              tone={admin.isError ? "bad" : overallHealthy ? "good" : "warn"}
            />
          }
        />

        {admin.isError && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-600 dark:text-red-400">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span>Failed to load admin telemetry: {admin.error.message}</span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
          <MetricCard
            label="Users"
            value={data ? data.metrics.users.toLocaleString() : "—"}
            note="From usage telemetry"
            icon={<Activity size={16} />}
            loading={admin.isLoading}
          />
          <MetricCard
            label="Documents"
            value={data ? data.metrics.documents.toLocaleString() : "—"}
            note="Indexed sources"
            icon={<Layers3 size={16} />}
            tone="violet"
            loading={admin.isLoading}
          />
          <MetricCard
            label="Queries"
            value={data ? data.metrics.queries.toLocaleString() : "—"}
            note="All-time requests"
            icon={<Gauge size={16} />}
            tone="amber"
            loading={admin.isLoading}
          />
          <MetricCard
            label="Avg latency"
            value={data ? `${data.metrics.avgLatency.toFixed(2)}s` : "—"}
            note="Retrieval + answer"
            icon={<Clock3 size={16} />}
            tone="cyan"
            loading={admin.isLoading}
          />
          <MetricCard
            label="Error rate"
            value={data ? `${data.metrics.errorRate.toFixed(1)}%` : "—"}
            note="Failed / total queries"
            icon={<AlertTriangle size={16} />}
            tone="coral"
            loading={admin.isLoading}
          />
          <MetricCard
            label="Daily active"
            value={data ? data.metrics.dailyActiveUsers.toLocaleString() : "—"}
            note="Latest usage record"
            icon={<Server size={16} />}
            tone="violet"
            loading={admin.isLoading}
          />
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.25fr)_minmax(330px,0.75fr)]">
          <div className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] p-5 sm:p-6">
              <div>
                <p className="eyebrow">API usage / 7 days</p>
                <h3 className="mt-1 text-lg font-semibold">Measured workspace requests</h3>
              </div>
              <span className="font-mono text-xs text-[var(--cyan-ink)]">
                {data ? `${data.summary.cacheHitRate}% cached` : "—"}
              </span>
            </div>
            <div className="h-[280px] p-4 sm:p-6">
              {data && data.apiUsage.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.apiUsage}>
                    <defs>
                      <linearGradient id="requestFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#35D5E8" stopOpacity={0.28} />
                        <stop offset="100%" stopColor="#35D5E8" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <Tooltip {...chartTooltip} formatter={(value: number) => [value.toLocaleString(), "Requests"]} />
                    <Area type="monotone" dataKey="requests" stroke="#35D5E8" strokeWidth={2.5} fill="url(#requestFill)" />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-[var(--muted)]">
                  No daily usage data recorded yet.
                </div>
              )}
            </div>
            <div className="grid grid-cols-3 border-t border-[var(--line)]">
              <div className="p-4 sm:p-5">
                <p className="eyebrow">Requests</p>
                <p className="mt-2 font-mono text-lg">
                  {data ? data.summary.totalRequests.toLocaleString() : "—"}
                </p>
              </div>
              <div className="border-l border-[var(--line)] p-4 sm:p-5">
                <p className="eyebrow">Cache hit</p>
                <p className="mt-2 font-mono text-lg text-[var(--cyan-ink)]">
                  {data ? `${data.summary.cacheHitRate}%` : "—"}
                </p>
              </div>
              <div className="border-l border-[var(--line)] p-4 sm:p-5">
                <p className="eyebrow">P95 latency</p>
                <p className="mt-2 font-mono text-lg">
                  {data ? `${data.summary.p95Latency.toFixed(2)}s` : "—"}
                </p>
              </div>
            </div>
          </div>

          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">System health</p>
              <h3 className="mt-1 text-lg font-semibold">Live service checks</h3>
            </div>
            <div className="divide-y divide-[var(--line)]">
              {data && (
                <>
                  <HealthRow
                    label="Gemini API"
                    status={data.health.api}
                    icon={Server}
                    detail={data.health.geminiConfigured ? "GEMINI_API_KEY configured" : "GEMINI_API_KEY missing"}
                  />
                  <HealthRow
                    label="MySQL / TiDB"
                    status={data.health.database}
                    icon={Database}
                    detail={data.health.databaseDetail}
                  />
                  <HealthRow
                    label="Vector index"
                    status={data.health.index}
                    icon={Layers3}
                    detail={`${data.corpus.chunks.toLocaleString()} chunks · ${data.health.ffmpegAvailable ? "ffmpeg ready" : "direct Gemini video"}`}
                  />
                </>
              )}
              <div className="flex items-center justify-between p-5">
                <div>
                  <p className="text-sm font-medium">Queue depth</p>
                  <p className="mt-1 text-[11px] text-[var(--muted)]">
                    Last indexed {data?.health.lastIndexed ?? "—"}
                  </p>
                </div>
                <span className="font-mono text-sm">{data?.health.queue ?? "—"}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] p-5 sm:p-6">
              <div>
                <p className="eyebrow">Token usage / 7 days</p>
                <h3 className="mt-1 text-lg font-semibold">Generation budget</h3>
              </div>
              <span className="font-mono text-xs text-[var(--muted)]">
                {data ? `$${data.summary.estimatedCostUsd.toFixed(4)} est.` : "—"}
              </span>
            </div>
            <div className="h-[230px] p-4 sm:p-6">
              {data && data.tokenUsage.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.tokenUsage}>
                    <CartesianGrid stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <YAxis axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <Tooltip {...chartTooltip} />
                    <Line type="monotone" dataKey="input" stroke="#8C7BFF" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="output" stroke="#35D5E8" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-[var(--muted)]">
                  No token usage history yet.
                </div>
              )}
            </div>
          </div>

          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">RAG evaluation / latest</p>
              <h3 className="mt-1 text-lg font-semibold">Measured quality trend</h3>
            </div>
            <div className="h-[230px] p-4 sm:p-6">
              {data && data.evaluationTrend.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.evaluationTrend}>
                    <CartesianGrid stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <YAxis domain={[0, 100]} axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} tickFormatter={value => `${value}%`} />
                    <Tooltip {...chartTooltip} formatter={(value: number) => [`${value.toFixed(1)}%`]} />
                    <Line type="monotone" dataKey="precision" stroke="#35D5E8" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="faithfulness" stroke="#8C7BFF" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="relevancy" stroke="#E8B95B" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-[var(--muted)]">
                  No evaluation trend recorded yet.
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.8fr)]">
          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">Failed requests / recent</p>
              <h3 className="mt-1 text-lg font-semibold">Nothing hidden in the logs</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Endpoint</th>
                    <th>Message</th>
                    <th>When</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.failures.length ? (
                    data.failures.map(failure => (
                      <tr key={failure.id}>
                        <td className="font-mono text-xs">{failure.endpoint}</td>
                        <td className="min-w-[220px] text-xs text-[var(--muted)]">{failure.message}</td>
                        <td className="whitespace-nowrap text-xs text-[var(--muted)]">{failure.at}</td>
                        <td>
                          {failure.status === "recovered" ? (
                            <span className="flex items-center gap-2 text-xs font-semibold text-[var(--cyan-ink)]">
                              <CheckCircle2 size={14} /> Recovered
                            </span>
                          ) : (
                            <span className="flex items-center gap-2 text-xs font-semibold text-[var(--amber-ink)]">
                              <TriangleAlert size={14} /> Blocked
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={4} className="text-center text-xs text-[var(--muted)]">
                        No failed requests recorded.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel overflow-hidden">
            <div className="border-b border-[var(--line)] p-5 sm:p-6">
              <p className="eyebrow">Traffic mix</p>
              <h3 className="mt-1 text-lg font-semibold">How answers are served</h3>
            </div>
            <div className="space-y-5 p-5 sm:p-6">
              {data?.providers.map(provider => (
                <div key={provider.name}>
                  <div className="flex items-center justify-between text-xs">
                    <span>{provider.name}</span>
                    <span className="font-mono text-[var(--muted)]">{provider.value}%</span>
                  </div>
                  <div className="mt-2 metric-bar">
                    <span
                      className={
                        provider.color === "cyan"
                          ? "bg-[var(--cyan)]"
                          : provider.color === "violet"
                            ? "bg-[var(--violet)]"
                            : "bg-[var(--amber)]"
                      }
                      style={{ width: `${provider.value}%` }}
                    />
                  </div>
                </div>
              ))}
              <div className="mt-6 flex gap-3 rounded-xl border border-[var(--line)] bg-[var(--subtle)] p-4">
                <ShieldCheck size={17} className="mt-0.5 text-[var(--cyan-ink)]" />
                <p className="text-xs leading-5 text-[var(--muted)]">
                  All answers retain their evidence trail, including cached responses.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function HealthRow({
  label,
  status,
  icon: Icon,
  detail,
}: {
  label: string;
  status: string;
  icon: LucideIcon;
  detail: string;
}) {
  const isOk = status === "operational";
  return (
    <div className="flex items-center justify-between p-5">
      <div className="flex items-center gap-3">
        <div className="mini-icon">
          <Icon size={15} />
        </div>
        <div>
          <p className="text-sm font-medium">{label}</p>
          <p className="mt-1 text-[11px] text-[var(--muted)]">{detail}</p>
        </div>
      </div>
      <span
        className={`flex items-center gap-2 text-xs font-semibold ${
          isOk ? "text-[var(--cyan-ink)]" : "text-[var(--amber-ink)]"
        }`}
      >
        <span className={`status-dot ${isOk ? "bg-[var(--cyan)]" : "bg-[var(--amber)]"}`} /> {status}
      </span>
    </div>
  );
}
