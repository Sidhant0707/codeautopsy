type SectionTagProps = {
  figure: string;
  children: React.ReactNode;
  light?: boolean;
  className?: string;
};

export default function SectionTag({
  figure,
  children,
  light = false,
  className = "",
}: SectionTagProps) {
  return (
    <div
      className={`flex items-center gap-3 font-atlas-mono text-[11px] uppercase tracking-[0.18em] ${
        light ? "text-paper/70" : "text-soft"
      } ${className}`}
    >
      <span className="text-signal">{figure}</span>
      <span aria-hidden className="h-px w-8 bg-current opacity-50" />
      <span>{children}</span>
    </div>
  );
}
