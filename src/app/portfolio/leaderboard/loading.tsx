export default function LeaderboardLoading() {
  return (
    <div className="space-y-8" role="status" aria-label="Loading the leaderboard">
      <div className="border-b border-zinc-800 pb-8 space-y-3">
        <div className="h-9 w-64 rounded-xl bg-zinc-900 animate-pulse" />
        <div className="h-4 w-full max-w-lg rounded bg-zinc-900/70 animate-pulse" />
      </div>
      <div className="h-11 w-80 max-w-full rounded-full bg-zinc-900/70 animate-pulse" />
      <div className="rounded-3xl border border-zinc-800 bg-zinc-950 divide-y divide-zinc-800/50">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 md:px-8 py-5">
            <div className="h-5 w-8 rounded bg-zinc-900 animate-pulse" />
            <div className="h-8 w-8 rounded-full bg-zinc-900 animate-pulse" />
            <div className="h-4 w-40 rounded bg-zinc-900 animate-pulse" />
            <div className="ml-auto h-4 w-16 rounded bg-zinc-900 animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}
