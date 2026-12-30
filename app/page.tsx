import { archiveMono, archiveSans } from "@/lib/archive/fonts";
import ArchiveLandingShell from "@/components/archive/ArchiveLandingShell";

export default function Home() {
  return (
    <ArchiveLandingShell
      fontClassName={`${archiveSans.variable} ${archiveMono.variable}`}
    />
  );
}
