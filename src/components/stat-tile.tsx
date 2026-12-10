import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Headline number with a plain-language explanation (a stat tile, not a chart). */
export function StatTile({
  label,
  value,
  sub,
  help,
  testId,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  help: string;
  testId?: string;
}) {
  return (
    <Card className="gap-1 py-4" data-testid={testId}>
      <CardHeader className="px-4">
        <CardDescription className="flex items-center gap-1">
          {label}
          <Tooltip>
            <TooltipTrigger
              className="text-muted-foreground hover:text-foreground"
              aria-label={`About ${label}`}
            >
              <InfoIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent className="max-w-64">{help}</TooltipContent>
          </Tooltip>
        </CardDescription>
        <CardTitle
          className="text-2xl tabular-nums"
          data-testid={testId ? `${testId}-value` : undefined}
        >
          {value}
        </CardTitle>
      </CardHeader>
      {sub ? <CardContent className="text-muted-foreground px-4 text-xs">{sub}</CardContent> : null}
    </Card>
  );
}
