import { createValidatedInputRule } from "./request-helpers.js";

export const preferValidatedBody = createValidatedInputRule({
  id: "h3/request/prefer-validated-body",
  title: "Use readValidatedBody for validated request bodies",
  description:
    "Consider reading and validating the request body through the H3 utility when it preserves behavior.",
  rawUtilities: ["readBody"],
  why: "readValidatedBody(event, validate) parses the body and runs the validator in one call, and answers a failed validation with a 400. It is not a drop-in swap: it parses with its own options, and in H3 v1 a validator that returns true, null, or undefined makes the helper return the raw input.",
  severity: "info",
  confidence: "heuristic-medium",
  validatedUtility: "readValidatedBody",
  docsUrl: "https://h3.dev/utils/request#readvalidatedbodyevent-validate",
  message: "This request body is read raw and validated separately.",
});
