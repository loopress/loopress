// Stable anchor of a heading or a question, so other pages can link to it: /faq#does-it-touch-my-content.
export const anchor = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
