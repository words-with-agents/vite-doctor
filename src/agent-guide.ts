export const doctorBugGuide = {
  title: "Reporting a Vite Doctor bug",
  description: [
    "Fix project findings locally. Correct invalid flags or config and restore missing evidence before retrying.",
    "For a Doctor crash on valid input, a malformed report or a false positive, try to reproduce it in a minimal synthetic project.",
    "If it reproduces, search GitHub Issues at https://github.com/words-with-agents/vite-doctor/issues for duplicates.",
    "If none match, draft an issue with the example, exact command and exit code. Include the Doctor, Node and framework versions, any Diagnostic Code and the expected and actual results.",
    "Keep secrets, private code, local paths, private URLs and raw logs or reports out of searches and issues. Show the user the draft and post only with explicit approval.",
  ].join("\n"),
};
