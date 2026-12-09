"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CampaignForm } from "@/components/campaigns/campaign-form";
import { BackLink, PageHeader } from "@/components/page";
import { useCreateCampaign } from "@/hooks/use-campaigns";
import { errorMessage } from "@/lib/api-client";

export default function NewCampaignPage() {
  const router = useRouter();
  const create = useCreateCampaign();
  return (
    <>
      <PageHeader
        back={<BackLink href="/campaigns" label="Campaigns" />}
        title="New campaign"
        description="Saved as a draft. You review a checklist and can send a test before it goes out."
      />
      <CampaignForm
        submitLabel="Save and review"
        submitting={create.isPending}
        error={create.error}
        onSubmit={(input) =>
          create.mutate(input, {
            onSuccess: (c) => router.push(`/campaigns/${c.id}`),
            onError: (e) => toast.error(errorMessage(e)),
          })
        }
      />
    </>
  );
}
