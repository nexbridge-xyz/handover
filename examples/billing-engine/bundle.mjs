const MODULES = ["src/tax.mjs", "src/invoice.mjs", "src/main.mjs"];

/** Joins the modules into one file. The same source always gives the same file. */
export function bundle(read) {
  const { name, version } = JSON.parse(read("package.json"));
  const code = MODULES.map((path) =>
    read(path)
      .replace(/^import .* from "\.[^\n]*\n/gm, "")
      .replace(/^export /gm, "")
      .trim(),
  );
  return `// ${name} ${version}\n${code.join("\n\n")}\n`;
}
