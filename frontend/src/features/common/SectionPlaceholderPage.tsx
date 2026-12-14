import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner } from "@/components/status/StatusBadges";

export function SectionPlaceholderPage({
  title,
  phase,
  description,
}: {
  title: string;
  phase: string;
  description: string;
}) {
  return (
    <div className="space-y-4">
      <PageHeader title={title} description={description} />
      <DataQualityBanner
        state="not_collected"
        detail={`Scheduled for implementation in ${phase} once the corresponding backend APIs are online.`}
      />
    </div>
  );
}
