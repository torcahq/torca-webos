/** The product's name and mark: the one place that says how they look. */
export const BRAND = "torca webOS";

export function Brand() {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
        <rect width="22" height="22" rx="6" fill="var(--color-ink)" />
        <path d="M6 7h10M11 7v9M7.5 12.5h7" stroke="white" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <span className="text-[16px] font-semibold tracking-tight whitespace-nowrap">
        torca <span className="font-normal text-ink-2">webOS</span>
      </span>
    </span>
  );
}
