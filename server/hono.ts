import { betterAuthHandler, betterAuthSessionMiddleware } from "./better-auth-handler";
import { PaymentCallbackService } from "./payment/callback-service";
import { MAX_PAYMENT_CALLBACK_BYTES, normalizePaymentCallbackPayload } from "./payment/callback-payload";
import { reportUnexpectedRequestError } from "./error-handling";
import { registerMediaRoutes } from "./media/routes";
import { telefuncHandler } from "./telefunc-handler";
import vike from "@vikejs/hono";
import { Hono, type Context } from "hono";
import type { PaymentProviderKind } from "./payment/registry";
import { PaymentLogService } from "./payment/log-service";
import { getTurnstileConfig } from "@/lib/turnstile-config";
import { env } from "./env";
import { handleDujiaoSupplierCallback } from "./supplier/callback";
import { HOMEPAGE_CACHE_TTL_MS, homepageCacheKey, homepageCacheTimestampHeader, isAnonymousHomepageRequest } from "./homepage-cache";

function getApp() {
  const app = new Hono<{ Bindings: Record<string, unknown> & { DB: D1Database } }>();
  app.onError(async (error, context) => {
    await reportUnexpectedRequestError("hono", error, context.req.raw);
    if (context.req.path.startsWith("/api/payments/")) return context.text("failure", 500);
    if (context.req.path.startsWith("/api/")) return context.json({ code: "INTERNAL_ERROR", message: "接口异常，请稍后重试。", data: null }, 500);
    return context.text("Internal Server Error", 500);
  });
  for (const [provider, path] of [["ALIPAY", "/api/payments/alipay/notify"], ["EPAY", "/api/payments/epay/notify"], ["BEPUSDT", "/api/payments/bepusdt/notify"], ["STRIPE", "/api/payments/stripe/notify"], ["HASHPAY", "/api/payments/hashpay/notify"], ["PERPAY", "/api/payments/perpay/notify"]] as const) {
    const handlePaymentCallback = async (context: Context<{ Bindings: Record<string, unknown> & { DB: D1Database } }>) => {
      const contentLength = Number(context.req.header("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_PAYMENT_CALLBACK_BYTES) {
        await new PaymentLogService(context.env.DB).writeBestEffort({ provider, eventType: "NOTIFY", verifyStatus: "FAILED", message: "PAYMENT_CALLBACK_TOO_LARGE" });
        return context.text("failure", 400);
      }
      const rawBodyBytes = provider === "PERPAY" ? new Uint8Array(await context.req.raw.arrayBuffer()) : undefined;
      const rawBody = rawBodyBytes ? new TextDecoder().decode(rawBodyBytes) : await context.req.text();
      let payload: Record<string, string>;
      try {
        payload = normalizePaymentCallbackPayload(context.req.method, context.req.url, rawBody, provider);
      } catch (cause) {
        await new PaymentLogService(context.env.DB).writeBestEffort({ provider, eventType: "NOTIFY", verifyStatus: "FAILED", message: "PAYMENT_CALLBACK_PAYLOAD_INVALID" });
        throw cause;
      }
      const result = await new PaymentCallbackService(context.env.DB, context.env).handle(provider as PaymentProviderKind, { payload, rawBody, rawBodyBytes, headers: context.req.raw.headers });
      return context.body(result.body, result.status as 200 | 400, { "content-type": result.contentType });
    };
    if (provider === "ALIPAY" || provider === "EPAY") app.on(["GET", "POST"], path, handlePaymentCallback);
    else app.post(path, handlePaymentCallback);
  }
  app.post("/api/suppliers/dujiao-next/callback/:accountId", async (context) => handleDujiaoSupplierCallback(context.env.DB, context.req.param("accountId"), context.req.raw));
  registerMediaRoutes(app);
  app.get("/api/security/turnstile", (context) => {
    const config = getTurnstileConfig(env);
    return context.json({ enabled: config.enabled, siteKey: config.enabled ? config.siteKey : null });
  });
  // 首页 60 秒边缘缓存：只缓存匿名裸首页的 SSR 响应。命中时直接返回缓存，
  // 未命中时正常渲染，成功返回的 200 text/html 再写入 Cache API。
  // 写入时用 x-yy-cached-at 做自己的过期判断，不依赖运行时的缓存过期语义；
  // 响应带 set-cookie（登录态变化）时绝不缓存。
  app.use(async (context, next) => {
    const request = context.req.raw;
    if (typeof caches === "undefined" || !isAnonymousHomepageRequest(request)) {
      await next();
      return;
    }
    const cache = (caches as unknown as { default: Cache }).default;
    const key = homepageCacheKey(request);
    const cached = await cache.match(key).catch(() => null);
    if (cached) {
      const cachedAt = Number(cached.headers.get(homepageCacheTimestampHeader()) ?? "");
      if (Number.isFinite(cachedAt) && Date.now() - cachedAt < HOMEPAGE_CACHE_TTL_MS) {
        const headers = new Headers(cached.headers);
        headers.delete(homepageCacheTimestampHeader());
        // 返回给浏览器/CDN 的副本必须标 no-store，否则 Cloudflare 边缘会按
        // 默认 4 小时把首页 HTML 再缓存一层，改价后最长 4 小时才更新。
        // 60 秒逻辑只由上面 x-yy-cached-at 的时间戳控制，不依赖 CDN。
        headers.set("cache-control", "no-store, max-age=0");
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
      }
      await cache.delete(key).catch(() => undefined);
    }
    await next();
    const response = context.res;
    if (response.status !== 200) return;
    if (!(response.headers.get("content-type") ?? "").includes("text/html")) return;
    if (response.headers.get("set-cookie")) return;
    const clone = response.clone();
    const headers = new Headers(clone.headers);
    headers.set("cache-control", "public, max-age=60");
    headers.set(homepageCacheTimestampHeader(), String(Date.now()));
    const stored = new Response(clone.body, { status: clone.status, statusText: clone.statusText, headers });
    const put = cache.put(key, stored).catch(() => undefined);
    if (context.executionCtx) context.executionCtx.waitUntil(put);
    else void put;
  });
  vike(app, [betterAuthSessionMiddleware, betterAuthHandler, telefuncHandler]);
  return app;
}
export const app = getApp();
