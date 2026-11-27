interface HeaderProps {
  supporterCount: number;
  currentView: 'studio' | 'admin';
  onNavigateStudio: () => void;
}

export function Header({
  supporterCount,
  currentView,
  onNavigateStudio,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#FAF9F6]/92 backdrop-blur-md border-b border-[#E4E7E2]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 sm:h-16 grid grid-cols-[1fr_auto_1fr] items-center gap-3 sm:gap-6">
        {/* Top-left: brand wordmark (text only without a logo) */}
        <div className="flex items-center min-w-0">
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onNavigateStudio();
            }}
            className="font-display font-bold text-sm sm:text-base tracking-tight text-[#141D18] whitespace-nowrap shrink-0 hover:text-[#064E3B] transition-colors"
          >
            DMC JUI Punjab
          </a>
        </div>

        {/* Center: single-line Profile Studio link */}
        <nav aria-label="Primary navigation" className="flex items-center justify-center">
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              onNavigateStudio();
            }}
            className={`text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 pb-0.5 border-b transition-colors ${
              currentView === 'studio'
                ? 'text-[#064E3B] border-[#064E3B]'
                : 'text-[#141D18]/75 border-transparent hover:text-[#141D18] hover:border-[#141D18]/30'
            }`}
          >
            Profile Studio
          </a>
        </nav>

        {/* Top-right: live SUPPORTERS counter badge */}
        <div className="flex items-center justify-end min-w-0">
          <div
            aria-label={`Total supporters: ${supporterCount.toLocaleString('en-US')}`}
            className="inline-flex items-center gap-1.5 sm:gap-2 bg-white border border-[#E4E7E2] rounded-md px-2.5 sm:px-3 py-1.5 shrink-0"
          >
            <span className="font-mono-tabular text-xs sm:text-sm font-bold text-[#064E3B] leading-none">
              {supporterCount.toLocaleString('en-US')}
            </span>
            <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#141D18]/70 leading-none whitespace-nowrap">
              SUPPORTERS
            </span>
          </div>
        </div>
      </div>
    </header>
  );
}
