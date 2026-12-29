import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules", ".probe", "dist"] },
  ...tseslint.configs.recommended,
);
