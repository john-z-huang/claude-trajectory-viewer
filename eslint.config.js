import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import hooks from "eslint-plugin-react-hooks";
import globals from "globals";
import ts from "typescript-eslint";

export default defineConfig(
  { ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**"] },
  js.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    extends: [ts.configs.recommended],
  },
  {
    files: ["apps/server/**/*.ts", "test/**/*.js", "fixtures/**/*.js", "eslint.config.js"],
    languageOptions: { globals: globals.nodeBuiltin },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}", "packages/client-runtime/**/*.ts"],
    languageOptions: { globals: globals.browser },
  },
  { files: ["apps/web/src/**/*.{ts,tsx}"], extends: [hooks.configs.flat.recommended] },
  prettier,
);
