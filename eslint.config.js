import { fixupPluginRules } from "@eslint/compat";
import eslint from "@eslint/js";
import { defineConfig, globalIgnores, includeIgnoreFile } from "eslint/config";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";
import eslintPluginAstro from "eslint-plugin-astro";
import pluginReact from "eslint-plugin-react";
import eslintPluginReactHooks from "eslint-plugin-react-hooks";
import path from "node:path";
import tseslint from "typescript-eslint";

// eslint-plugin-react still uses context APIs removed in ESLint 10; wrap it until it ships native support.
const reactPlugin = fixupPluginRules(pluginReact);

const gitignorePath = path.resolve(import.meta.dirname, ".gitignore");

const baseConfig = defineConfig({
  extends: [eslint.configs.recommended, tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: import.meta.dirname,
    },
  },
  rules: {
    "no-console": "warn",
    "no-unused-vars": "off",
    "@typescript-eslint/no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        ignoreRestSiblings: true,
      },
    ],
    "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
    "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
  },
});

const reactConfig = defineConfig({
  files: ["**/*.{js,jsx,ts,tsx}"],
  extends: [eslintPluginReactHooks.configs.flat["recommended-latest"]],
  plugins: { react: reactPlugin },
  languageOptions: {
    ...pluginReact.configs.flat.recommended.languageOptions,
    globals: {
      window: true,
      document: true,
    },
  },
  settings: { react: { version: "detect" } },
  rules: {
    ...pluginReact.configs.flat.recommended.rules,
    "react/react-in-jsx-scope": "off",
  },
});

const astroConfig = defineConfig({
  files: ["**/*.astro"],
  languageOptions: {
    // astro-eslint-parser does not support projectService yet and warns on every file; hand it a project path instead.
    parserOptions: { projectService: false, project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
  },
  rules: {
    "astro/no-set-html-directive": "error",
    "astro/no-unused-css-selector": "warn",
    "astro/prefer-class-list-directive": "warn",
  },
});

// API routes read a POST body and the list view only through the helpers that log a rejected one (W6 of
// context/audits/observability/2026-11-26_auth-writes-lookup.md): an empty `catch {}` around formData() or a silent
// parseListView() would turn broken markup into "Nieprawidłowe dane formularza." with nothing in Workers Logs.
// The selectors match any access, not only a direct call, so an alias (`import { parseListView as p }`), a namespace
// (`lv.parseListView`), `request["formData"]`, destructuring and `Reflect.apply(Request.prototype.formData, …)` fail too.
const readFormMessage = "Read the body through readForm from @/lib/form-body: it logs a body that is not form data.";
const readListViewMessage =
  "Read the list view through readListView from @/lib/list-view: it logs the rejected fields.";
const apiRoutesConfig = defineConfig({
  files: ["src/pages/api/**/*.ts"],
  rules: {
    "no-restricted-syntax": [
      "error",
      { selector: "MemberExpression[property.name='formData']", message: readFormMessage },
      { selector: "MemberExpression[property.value='formData']", message: readFormMessage },
      { selector: "ObjectPattern > Property[key.name='formData']", message: readFormMessage },
      { selector: "ImportSpecifier[imported.name='parseListView']", message: readListViewMessage },
      { selector: "MemberExpression[property.name='parseListView']", message: readListViewMessage },
    ],
  },
});

const scriptsConfig = defineConfig({
  files: ["scripts/**/*.mjs"],
  extends: [tseslint.configs.disableTypeChecked],
  languageOptions: { globals: { console: true, process: true, fetch: true, URLSearchParams: true } },
  rules: { "no-console": "off" },
});

export default defineConfig(
  includeIgnoreFile(gitignorePath),
  // Course tooling (skills and their scripts) sits outside tsconfig and is not app code.
  globalIgnores([".claude/"]),
  baseConfig,
  reactConfig,
  eslintPluginAstro.configs["flat/recommended"],
  eslintPluginAstro.configs["flat/jsx-a11y-recommended"],
  astroConfig,
  apiRoutesConfig,
  scriptsConfig,
  eslintPluginPrettier,
);
