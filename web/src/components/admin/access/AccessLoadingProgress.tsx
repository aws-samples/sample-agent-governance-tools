/** Access screens only; same dots and reduced-motion behavior as IA-118. */
export function AccessLoadingProgress({ label }: { label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      className="mb-4 flex h-8 items-center justify-center gap-1.5"
    >
      {[0, 1, 2, 3].map((dot) => (
        <span
          key={dot}
          aria-hidden="true"
          className="size-1.5 rounded-full bg-primary/75 motion-safe:animate-bounce motion-reduce:animate-none"
          style={{ animationDelay: `${dot * 140}ms` }}
        />
      ))}
    </div>
  );
}
