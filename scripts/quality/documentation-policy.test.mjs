import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkDocumentationPolicy } from "./documentation-policy.mjs";

const importantFolders = [
  ".agents",
  ".agents/rules",
  ".maia",
  ".github",
  ".githooks",
  "apps",
  "packages",
  "scripts",
  "services",
];
const standardComponents = ["apps/cli", "packages/protocol", "services/node"];

/** @param {string} root @param {ReadonlyArray<string>} components */
const writeComponentIndex = (root, components) => {
  writeFileSync(
    join(root, "AGENTS.md"),
    components
      .map((component) => `[README](./${component}/README.md)`)
      .join("\n"),
  );
};

/** @param {string} root @param {string} component */
const registerComponent = (root, component) => {
  const directory = join(root, ...component.split("/"));
  const name = `@fixture/${component.replace("/", "-")}`;
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ name })}\n`,
  );
  writeFileSync(join(directory, "README.md"), `# ${component}\n`);
};

/** @param {ReadonlyArray<string>} [components] */
const createRepository = (components = standardComponents) => {
  const root = mkdtempSync(join(tmpdir(), "maia-documentation-policy-"));
  writeFileSync(join(root, "README.md"), "# Repository\n");
  writeFileSync(join(root, "ROADMAP.md"), "# Roadmap\n");
  writeFileSync(join(root, "llms.txt"), "# Repository\n");
  importantFolders.forEach((folder) => {
    const directory = join(root, folder);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "README.md"), `# ${folder}\n`);
  });
  components.forEach((component) => {
    registerComponent(root, component);
  });
  writeComponentIndex(root, components);
  return root;
};

/** @param {(root: string) => void} run */
const withRepository = (run) => {
  const root = createRepository();
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("accepts bounded registered components and important folders", () => {
  withRepository((root) => {
    assert.deepEqual(checkDocumentationPolicy({ root }), []);
  });
});

void test("rejects missing repository entry-point documents", () => {
  withRepository((root) => {
    rmSync(join(root, "README.md"));
    rmSync(join(root, "ROADMAP.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "README.md: required repository entry-point document is missing; add a regular UTF-8 text file",
      "ROADMAP.md: required repository entry-point document is missing; add a regular UTF-8 text file",
    ]);
  });
});

void test("rejects non-file and symbolic-link repository entry points", () => {
  withRepository((root) => {
    const rootReadme = join(root, "README.md");
    const discoveryIndex = join(root, "llms.txt");
    rmSync(rootReadme);
    mkdirSync(rootReadme);
    rmSync(discoveryIndex);
    writeFileSync(join(root, "outside-docs.md"), "# outside\n");
    symlinkSync(join(root, "outside-docs.md"), discoveryIndex);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "README.md: repository entry-point document must be a regular file and must not be a symbolic link",
      "llms.txt: repository entry-point document must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("validates repository entry-point UTF-8 and byte bounds", () => {
  withRepository((root) => {
    writeFileSync(join(root, "README.md"), Buffer.from([255]));
    writeFileSync(join(root, "ROADMAP.md"), Buffer.alloc(256 * 1024 + 1, 0x61));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "README.md: repository entry-point document must contain valid UTF-8 text",
      "ROADMAP.md: repository entry-point document exceeds the 262144 byte inspection limit",
    ]);
  });
});

void test("rejects an empty repository entry-point document", () => {
  withRepository((root) => {
    writeFileSync(join(root, "README.md"), " \n");
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "README.md: repository entry-point document must contain non-empty UTF-8 Markdown",
    ]);
  });
});

void test("accepts angle-wrapped component routes with link titles", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "AGENTS.md"),
      standardComponents
        .map(
          (component) =>
            `[README](<./${component}/README.md> "component documentation")`,
        )
        .join("\n"),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), []);
  });
});

void test("rejects a missing registered-component README", () => {
  withRepository((root) => {
    rmSync(join(root, "packages", "protocol", "README.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "packages/protocol/README.md: required component README is missing; add a regular file beside packages/protocol/package.json",
    ]);
  });
});

void test("rejects a directory in place of a component README", () => {
  withRepository((root) => {
    const readme = join(root, "packages", "protocol", "README.md");
    rmSync(readme);
    mkdirSync(readme);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "packages/protocol/README.md: component README must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("rejects a symbolic-link registered-component README", () => {
  withRepository((root) => {
    const readme = join(root, "apps", "cli", "README.md");
    rmSync(readme);
    writeFileSync(join(root, "outside.md"), "# outside\n");
    symlinkSync(join(root, "outside.md"), readme);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps/cli/README.md: component README must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("rejects empty and malformed UTF-8 component READMEs", () => {
  withRepository((root) => {
    writeFileSync(join(root, "apps", "cli", "README.md"), " \n");
    writeFileSync(
      join(root, "services", "node", "README.md"),
      Buffer.from([255]),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps/cli/README.md: component README must contain non-empty UTF-8 Markdown",
      "services/node/README.md: component README must contain valid UTF-8 text",
    ]);
  });
});

void test("bounds component README bytes before reading content", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "services", "node", "README.md"),
      Buffer.alloc(256 * 1024 + 1, 0x61),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "services/node/README.md: component README exceeds the 262144 byte inspection limit",
    ]);
  });
});

void test("rejects malformed component manifest JSON without de-registering the component", () => {
  withRepository((root) => {
    writeFileSync(join(root, "apps", "cli", "package.json"), "{\n");
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps/cli/package.json: component manifest must be a valid JSON object",
    ]);
  });
});

void test("requires a non-empty component package name", () => {
  withRepository((root) => {
    writeFileSync(join(root, "apps", "cli", "package.json"), "{}\n");
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps/cli/package.json: component manifest must declare a non-empty string name",
    ]);
  });
});

void test("bounds component manifest bytes before JSON parsing", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "packages", "protocol", "package.json"),
      Buffer.alloc(64 * 1024 + 1, 123),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "packages/protocol/package.json: component manifest exceeds the 65536 byte inspection limit",
    ]);
  });
});

void test("rejects non-object and malformed UTF-8 component manifests", () => {
  withRepository((root) => {
    writeFileSync(join(root, "apps", "cli", "package.json"), "[]\n");
    writeFileSync(
      join(root, "services", "node", "package.json"),
      Buffer.from([255]),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps/cli/package.json: component manifest must be a valid JSON object",
      "services/node/package.json: component manifest must contain valid UTF-8 text",
    ]);
  });
});

void test("rejects a symbolic-link component manifest without following it", () => {
  withRepository((root) => {
    const manifest = join(root, "services", "node", "package.json");
    rmSync(manifest);
    writeFileSync(join(root, "outside-package.json"), '{"name":"outside"}\n');
    symlinkSync(join(root, "outside-package.json"), manifest);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "services/node/package.json: component manifest must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("rejects a missing current component-index route", () => {
  withRepository((root) => {
    writeComponentIndex(root, ["apps/cli", "services/node"]);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: missing current README route for packages/protocol; add a Markdown link to ./packages/protocol/README.md",
    ]);
  });
});

void test("does not count commented or fenced examples as current routes", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "AGENTS.md"),
      [
        "[README](./apps/cli/README.md)",
        "[README](./services/node/README.md)",
        "<!-- [README](./packages/protocol/README.md) -->",
        "```text",
        "[README](./packages/protocol/README.md)",
        "```",
      ].join("\n"),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: missing current README route for packages/protocol; add a Markdown link to ./packages/protocol/README.md",
    ]);
  });
});

void test("rejects duplicate current component-index routes", () => {
  withRepository((root) => {
    writeComponentIndex(root, [...standardComponents, "apps/cli"]);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: duplicate README route for apps/cli appears 2 times; keep exactly one link",
    ]);
  });
});

void test("rejects stale routes for unregistered immediate folders", () => {
  withRepository((root) => {
    mkdirSync(join(root, "apps", "unregistered"));
    writeComponentIndex(root, [...standardComponents, "apps/unregistered"]);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: stale README route for apps/unregistered has no immediate package manifest; remove the link or register the component",
    ]);
  });
});

void test("ignores immediate folders without a package manifest or index route", () => {
  withRepository((root) => {
    mkdirSync(join(root, "apps", "unregistered"));
    assert.deepEqual(checkDocumentationPolicy({ root }), []);
  });
});

void test("does not follow a symbolic-link component directory", () => {
  withRepository((root) => {
    const outside = join(root, "outside-component");
    mkdirSync(outside);
    writeFileSync(join(outside, "package.json"), '{"name":"outside"}\n');
    writeFileSync(join(outside, "README.md"), "# outside\n");
    symlinkSync(outside, join(root, "apps", "linked"));
    writeComponentIndex(root, [...standardComponents, "apps/linked"]);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: stale README route for apps/linked has no immediate package manifest; remove the link or register the component",
    ]);
  });
});

void test("rejects missing important-folder README coverage", () => {
  withRepository((root) => {
    rmSync(join(root, ".github", "README.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".github/README.md: required navigation README is missing; document purpose, ownership, child shape, navigation, verification, and canonical links",
    ]);
  });
});

void test("accepts repository-visible .agents navigation coverage at both levels", () => {
  withRepository((root) => {
    assert.deepEqual(checkDocumentationPolicy({ root }), []);
  });
});

void test("rejects missing .agents navigation README", () => {
  withRepository((root) => {
    rmSync(join(root, ".agents", "README.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".agents/README.md: required navigation README is missing; document purpose, ownership, child shape, navigation, verification, and canonical links",
    ]);
  });
});

void test("rejects missing .agents/rules navigation README", () => {
  withRepository((root) => {
    rmSync(join(root, ".agents", "rules", "README.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".agents/rules/README.md: required navigation README is missing; document purpose, ownership, child shape, navigation, verification, and canonical links",
    ]);
  });
});

void test("requires repository-visible .maia navigation coverage", () => {
  withRepository((root) => {
    rmSync(join(root, ".maia", "README.md"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".maia/README.md: required navigation README is missing; document purpose, ownership, child shape, navigation, verification, and canonical links",
    ]);
  });
});

void test("does not follow a symbolic-link .maia navigation README", () => {
  withRepository((root) => {
    const readme = join(root, ".maia", "README.md");
    rmSync(readme);
    writeFileSync(join(root, "outside-maia.md"), "# outside\n");
    symlinkSync(join(root, "outside-maia.md"), readme);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".maia/README.md: navigation README must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("validates important-folder README content and bounds", () => {
  withRepository((root) => {
    writeFileSync(join(root, ".github", "README.md"), Buffer.from([255]));
    writeFileSync(
      join(root, ".githooks", "README.md"),
      Buffer.alloc(256 * 1024 + 1, 0x61),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      ".githooks/README.md: navigation README exceeds the 262144 byte inspection limit",
      ".github/README.md: navigation README must contain valid UTF-8 text",
    ]);
  });
});

void test("allows bounded consolidated area READMEs", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "services", "README.md"),
      Buffer.alloc(256 * 1024 + 1, 0x61),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), []);
  });
});

void test("bounds consolidated area READMEs", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "services", "README.md"),
      Buffer.alloc(2 * 1024 * 1024 + 1, 0x61),
    );
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "services/README.md: navigation README exceeds the 2097152 byte inspection limit",
    ]);
  });
});

void test("rejects a symbolic-link important folder", () => {
  withRepository((root) => {
    rmSync(join(root, "scripts"), { recursive: true });
    symlinkSync(join(root, "outside-scripts"), join(root, "scripts"));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "scripts: important folder must be a real directory and must not be a symbolic link",
    ]);
  });
});

void test("rejects a symbolic-link component index", () => {
  withRepository((root) => {
    const index = join(root, "AGENTS.md");
    rmSync(index);
    writeFileSync(join(root, "outside-index.md"), "# outside\n");
    symlinkSync(join(root, "outside-index.md"), index);
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: component index must be a regular file and must not be a symbolic link",
    ]);
  });
});

void test("validates component-index UTF-8 and byte bounds", () => {
  withRepository((root) => {
    writeFileSync(join(root, "AGENTS.md"), Buffer.from([255]));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: component index must contain valid UTF-8 text",
    ]);
    writeFileSync(join(root, "AGENTS.md"), Buffer.alloc(256 * 1024 + 1, 0x61));
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "AGENTS.md: component index exceeds the 262144 byte inspection limit",
    ]);
  });
});

void test("bounds each immediate component-container scan", () => {
  withRepository((root) => {
    Array.from({ length: 255 }, (_, index) => index).forEach((index) => {
      mkdirSync(join(root, "apps", `extra-${String(index).padStart(3, "0")}`));
    });
    assert.deepEqual(checkDocumentationPolicy({ root }), [
      "apps: immediate component scan exceeds 256 entries; remove generated children or split the workspace before rerunning the gate",
    ]);
  });
});

void test("sorts diagnostics deterministically without absolute paths or manifest content", () => {
  withRepository((root) => {
    writeFileSync(
      join(root, "apps", "cli", "package.json"),
      '{"credential":"do-not-leak"}\n',
    );
    rmSync(join(root, "packages", "protocol", "README.md"));
    writeComponentIndex(root, ["apps/cli"]);
    const findings = checkDocumentationPolicy({ root });
    assert.deepEqual(findings, [...findings].sort());
    assert.deepEqual(checkDocumentationPolicy({ root }), findings);
    findings.forEach((finding) => {
      assert.doesNotMatch(finding, /do-not-leak/u);
      assert.ok(!finding.includes(root));
    });
  });
});

void test("rejects registered unsafe directory names without echoing them", () => {
  withRepository((root) => {
    const unsafeName = "secret\ncomponent";
    const unsafe = join(root, "apps", unsafeName);
    mkdirSync(unsafe);
    writeFileSync(join(unsafe, "package.json"), '{"name":"unsafe"}\n');
    const findings = checkDocumentationPolicy({ root });
    assert.deepEqual(findings, [
      "apps: registered immediate component has an unsupported directory name; use 1-128 ASCII letters, digits, dot, underscore, or hyphen",
    ]);
    assert.ok(!findings[0]?.includes(unsafeName));
  });
});
