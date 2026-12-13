/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_OTEAM_SERVER_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.module.less" {
  const classes: Record<string, string>;
  export default classes;
}

declare module "*.less";
