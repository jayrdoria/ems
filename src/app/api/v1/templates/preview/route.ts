import { apiRoute } from "@/server/api/handler";
import { prepareTemplate, previewTemplateSchema } from "@/server/templates/service";

/**
 * Sanitized HTML + generated text + warnings, without saving (paste-and-check step).
 * The UI must render the returned HTML in a sandboxed iframe.
 */
export const POST = apiRoute(
  { access: "user", body: previewTemplateSchema, maxBodyBytes: 2_000_000 },
  async (ctx) => prepareTemplate(ctx.body.html, ctx.body.text),
);
