interface FooterProps {
  onNavigateAdmin: () => void;
}

export function Footer({ onNavigateAdmin }: FooterProps) {
  return (
    <footer className="relative z-10 border-t border-[#E4E7E2] bg-[#FAF9F6]/85 backdrop-blur-sm mt-12">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 flex flex-col items-center justify-center gap-2 text-center">
        <p className="text-xs sm:text-sm text-[#141D18]/80">
          <span className="text-[#B08D57] font-semibold tracking-wide">Designed BY:</span>{' '}
          <span className="font-display font-semibold text-[#141D18]">
            Muhammad Sufiyan Malik
          </span>
        </p>
        <a
          href="#admin"
          onClick={(e) => {
            e.preventDefault();
            onNavigateAdmin();
          }}
          className="text-[11px] font-medium text-[#141D18]/45 hover:text-[#064E3B] transition-colors"
        >
          Admin Console
        </a>
      </div>
    </footer>
  );
}
