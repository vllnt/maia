import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import ts from "typescript";

// The config imports React Native, so read its literal theme tables instead of executing it.
const readThemes = async () => {
  const source = ts.createSourceFile(
    "tamagui.config.ts",
    await readFile(new URL("tamagui.config.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const tables = new Map<string, Map<string, string>>();
  const valueOf = (expression: ts.Expression): string => {
    if (ts.isStringLiteral(expression)) return expression.text;
    if (
      ts.isPropertyAccessExpression(expression) &&
      ts.isIdentifier(expression.expression)
    ) {
      const value = tables
        .get(expression.expression.text)
        ?.get(expression.name.text);
      if (value !== undefined) return value;
    }
    throw new Error(`Unsupported theme value: ${expression.getText(source)}`);
  };
  const objectOf = (
    expression: ts.Expression | undefined,
  ): ts.ObjectLiteralExpression | undefined => {
    if (expression && ts.isAsExpression(expression))
      return objectOf(expression.expression);
    return expression && ts.isObjectLiteralExpression(expression)
      ? expression
      : undefined;
  };
  source.statements.filter(ts.isVariableStatement).forEach((statement) => {
    statement.declarationList.declarations.forEach((declaration) => {
      const object = objectOf(declaration.initializer);
      const name = declaration.name.getText(source);
      if (!object || !["darkColors", "lightColors", "palette"].includes(name))
        return;
      tables.set(
        name,
        new Map(
          object.properties
            .filter(ts.isPropertyAssignment)
            .map((property) => [
              property.name.getText(source),
              valueOf(property.initializer),
            ]),
        ),
      );
    });
  });
  const theme = (name: string) => {
    const table = tables.get(name);
    assert.ok(table, `${name} is declared in tamagui.config.ts`);
    return table;
  };
  return { dark: theme("darkColors"), light: theme("lightColors") };
};

const luminance = (hex: string) => {
  const match = /^#([\dA-F]{2})([\dA-F]{2})([\dA-F]{2})$/iu.exec(hex);
  assert.ok(match, `${hex} is an opaque hex color`);
  const [red, green, blue] = match.slice(1).map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
};

const contrast = (foreground: string, background: string) => {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
};

// Each semantic text role paired with the surface that renders it.
const textPairs = [
  ["foreground", "background"],
  ["foreground", "surfaceRaised"],
  ["foreground", "surfaceInset"],
  ["foreground", "sidebar"],
  ["cardForeground", "card"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "background"],
  ["primaryForeground", "primary"],
  ["secondaryForeground", "secondary"],
  ["accentForeground", "accent"],
  ["destructiveForeground", "destructive"],
  ["errorForeground", "background"],
  ["diffAddedForeground", "diffAdded"],
  ["diffRemovedForeground", "diffRemoved"],
  ["statusPositiveForeground", "statusPositive"],
  ["statusWarningForeground", "statusWarning"],
  ["statusNegativeForeground", "statusNegative"],
  ["statusPositiveForeground", "card"],
  ["statusWarningForeground", "card"],
  ["statusNegativeForeground", "card"],
  ["foreground", "hover"],
  ["foreground", "pressed"],
  ["foreground", "card"],
  ["mutedForeground", "card"],
  ["terminalForeground", "terminalBackground"],
] as const;

void test("semantic text roles meet WCAG AA contrast in both themes", async () => {
  const themes = await readThemes();
  const failures = Object.entries(themes).flatMap(([themeName, theme]) =>
    textPairs.flatMap(([foreground, background]) => {
      const ratio = contrast(
        theme.get(foreground) ?? "",
        theme.get(background) ?? "",
      );
      return ratio >= 4.5
        ? []
        : [`${themeName} ${foreground}/${background} ${ratio.toFixed(2)}:1`];
    }),
  );
  assert.deepEqual(failures, []);
});

// Non-text boundaries a person must see to find a control (WCAG 1.4.11).
const boundaryPairs = [
  ["input", "card"],
  ["input", "background"],
  ["focusRing", "card"],
  ["focusRing", "background"],
] as const;

void test("field boundaries and the focus ring keep 3:1 contrast in both themes", async () => {
  const themes = await readThemes();
  const failures = Object.entries(themes).flatMap(([themeName, theme]) =>
    boundaryPairs.flatMap(([boundary, surface]) => {
      const ratio = contrast(
        theme.get(boundary) ?? "",
        theme.get(surface) ?? "",
      );
      return ratio >= 3
        ? []
        : [`${themeName} ${boundary}/${surface} ${ratio.toFixed(2)}:1`];
    }),
  );
  assert.deepEqual(failures, []);
});
