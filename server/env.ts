import { env as cloudflareEnv } from "cloudflare:workers";

type AppEnv = typeof cloudflareEnv & {
  ADMIN_PATH?: string;

  // R2 自定义域名直出图片（例如 https://img.dawanjia.ccwu.cc），未设置时走站内代理。
  MEDIA_PUBLIC_BASE_URL?: string;

  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
};

export const env = cloudflareEnv as AppEnv;
