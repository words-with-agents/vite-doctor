import { createRule } from "../../../core/index.js";
import { report } from "./shared.js";

import { createTypeAliasResolver } from "./type-aliases.js";

const ruleId = "typescript/evidence/no-unknown-type-aliases";

export const noUnknownTypeAliases = createRule({
  meta: {
    id: "typescript/evidence/no-unknown-type-aliases",
    title: "Keep unknown visible at its boundary",
    description: "Report a type alias that resolves to `unknown` within the same file.",
    why: "Renaming unknown makes an unparsed value look like a domain contract without adding evidence. Callers still cannot use the value safely, but the alias hides where parsing belongs.",
    recommendedReplacement:
      "Delete the alias. Write `unknown` on the parameter or variable where the unparsed value enters, parse it there, and use the parsed type everywhere after.",
    examples: [
      {
        title: "Take unknown at the boundary and return the parsed type",
        language: "ts",
        invalid:
          "type ExternalUser = unknown\n\nexport function saveUser(user: ExternalUser) {\n  db.insert(user as User)\n}",
        valid:
          "const UserSchema = z.object({ id: z.string(), email: z.string() })\ntype User = z.infer<typeof UserSchema>\n\nexport function saveUser(input: unknown) {\n  const user: User = UserSchema.parse(input)\n  db.insert(user)\n}",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    return {
      Program(node) {
        const resolver = createTypeAliasResolver(node);
        for (const declaration of resolver.aliases) {
          if (!resolver.resolvesToKeyword(declaration.typeAnnotation, "TSUnknownKeyword")) continue;
          report(
            ctx,
            declaration.id,
            ruleId,
            `Type alias "${declaration.id.name}" hides an unknown value without parsing it.`,
            "Keep unknown explicit at the boundary or replace the alias with the parsed owner type.",
          );
        }
      },
    };
  },
});
