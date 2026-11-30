export const prerender = true;

import schema from "@loopress/cli/schema/project-config";

export function GET() {
  return new Response(JSON.stringify(schema, null, 2), {
    headers: {
      "Content-Type": "application/json",
    },
  });
}
